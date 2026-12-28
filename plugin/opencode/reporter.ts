// The OpenCode reporter's runtime (#855): one Reporter per location, many root sessions in it. `handle` folds an event
// and returns at once; only `tick` and `close` talk to the server, so the event loop never waits on the network. Each
// root has its own Transport (queue, backoff, acks), which keeps a slow server from stalling the other roots.
import path from 'node:path';
import { outputTimes, readTail } from '../core/background.ts';
import { nodeOutputFs } from './outputFs.ts';
import { excerpt, explainPrompt } from '../core/failures.ts';
import { lastSegment, readChanges, readGitState, type Runner } from '../core/git.ts';
import { gitPlace } from '../core/place.ts';
import { isLaunchId, LAUNCH_ENDED, launchId, launchName } from '../core/launch.ts';
import { readFileDiff } from '../core/fileDiff.ts';
import type { AdminNotice, BrainMode, DiffRequest, MachineInfo, RecordingGrant } from '../core/protocol.ts';
import { ADMIN_NOTICE_TOAST_MS, AdminNoticeSeen, adminNoticeToast } from '../core/adminNotice.ts';
import { Responder, sessionPath } from '../core/respond.ts';
import { connectFailed, isRecordingGrant, Transport, type FetchLike } from '../core/transport.ts';
import { setTitle } from '../core/plan.ts';
import type { PeerToolName } from '../core/peerTools.ts';
import { runBrainTool, type BrainToolName } from '../core/brainTools.ts';
import { OfflineSessions, statusLine, type OfflineCall, type OfflineFs } from '../core/brainOffline.ts';
import { UNREACHABLE_MS } from '../core/brainMemorySession.ts';
import { isOwnMemoryPath } from '../core/brainMemory.ts';
import { OpenCodeMemory, type OpenCodeMemoryHost } from './memoryMode.ts';

/** How long a brain tool waits for Podium: inside a tool call's patience, as the messaging tools do. */
const BRAIN_CALL_WAIT_MS = 8000;
import { Peers } from './peers.ts';
import type { NotifyOptions } from './notice.ts';
import { Answering, RESPOND_OFF, type Consent, type Host } from './answering.ts';
import { buildReport, type ReportMeta } from './report.ts';
import { holdForPlace } from '../core/firstReport.ts';
import { limitLine, refusedLine, startLine, stoppedLine } from './recordingLines.ts';
import { announce as announceRoot, apply, endQuiet, finish, newStore, setWatched, setWatchedBackground, setWatchedOutput, sweep, setBackground, loopChain, type BusEvent, type IdleJob, type Root, type Store } from './state.ts';

export interface ReporterOptions {
  serverUrl: string;
  userName: string | null;
  machine: MachineInfo | null;
  /** How long a root is quiet before it reports `done`. At or below the location's idle timeout. */
  idleMs: number;
  heartbeatMs: number;
  /** The `sessionName` option, used when OpenCode has not named the session. */
  sessionName?: string | null;
  version: string;
  build?: string | null;
  /** The day (YYYYMMDD) of the nightly this build is (#1394). */
  nightly?: string | null;
  engineVersion: string | null;
  hostSurface: string | null;
  /** The file diff consent (`PODIUM_FILE_DIFF`): answer requests for one file's diff. Off when absent. */
  fileDiff?: boolean;
  /** The `fileDiffPreload` option, on unless turned off. Only meaningful with `fileDiff`. */
  fileDiffPreload?: boolean;
  /** What this machine allows the brain to do (`PODIUM_BRAIN`, #1395): `off` when absent. Sent in each report; the server takes the lower of it and the person's mode for this reporter. */
  brain?: BrainMode;
  /** The activity feed consent (`PODIUM_ACTIVITY_FEED`): keep and send the feed of each loop the server says is watched. Off when absent. */
  activityFeed?: boolean;
  /** The activity output consent (`PODIUM_ACTIVITY_OUTPUT`): a shell call's output may go out, for a loop a viewer has open. Needs `activityFeed`. */
  activityOutput?: boolean;
  /** The background output consent (`PODIUM_BACKGROUND_OUTPUT`): a background shell's whole command and output may go out, for a loop a viewer has the Background tab open on. Needs `activityFeed`. */
  backgroundOutput?: boolean;
  /** The full prompts consent (`PODIUM_FULL_PROMPTS`): send each agent's whole prompt and answer, once. */
  fullPrompts?: boolean;
  /** The explain failures consent (`PODIUM_EXPLAIN_FAILURES`): a small model is asked to explain each new failure, from its redacted record only. Off when absent. */
  explainFailures?: boolean;
  /** The peers consent (`PODIUM_PEERS`): this orchestrator may message the person's other orchestrators. Off when absent. */
  peers?: boolean;
  /** The session recording consent (`PODIUM_SESSION_RECORDING`): the owner's yes to being recorded when the Admin and the session's chooser have said yes too. */
  sessionRecording?: boolean;
}

export interface ReporterDeps {
  fetch: FetchLike;
  now: () => number;
  /** A runner for git commands that works in `cwd` (the session's directory), not in the plugin's. */
  runIn: (cwd: string) => Runner;
  log: (line: string) => void;
  /** The name `/podium name` kept for a session (`ctx.storage`), or null; asked once for each root when it appears (#987). */
  loadName?: (rootId: string) => Promise<string | null>;
  /** The title OpenCode gave a root, kept by `saveTitle` (`ctx.storage`), or null; asked once for each root, like `loadName` (#1352). */
  loadTitle?: (rootId: string) => Promise<string | null>;
  /** Keeps a root's title each time OpenCode gives or changes it: a resumed session is sent no title event. Never awaited. */
  saveTitle?: (rootId: string, title: string) => void;
  /**
   * Whether a TUI is attached, so the session is open and quiet is not the end of it (#984). Absent: quiet roots end after `idleMs`. Where it is given, an Admin
   * callout is held until it is true and counts as shown only when the TUI part says so (`adminShown`, #1051): the TUI part may be gone for up to the attach
   * time limit, or not listening yet, and a toast sent then goes nowhere.
   */
  attached?: () => boolean;
  /** Tells the person something once, in a place they see: what a recording of their session is doing (#353). Absent: nothing is shown. */
  notify?: (line: string, opts?: NotifyOptions) => void;
  /** What is wrong with the secure connection right now, or null (#948). Its status word leads `statusText`. */
  problem?: () => { status: string } | null;
  /** What answering may do in OpenCode, and what the person allowed. Absent: the reporter only watches. */
  /**
   * The context window of a model, or null when OpenCode does not say. Asked in the background the first time a model is seen; a report
   * carries the window once the answer is in. Never awaited by `handle`.
   */
  windowOf?: (provider: string, model: string) => Promise<number | null>;
  /**
   * Asks a model for a short text from a prompt (`ctx.experimental.generate.text`), or null when it says nothing. Absent where the host cannot generate.
   * Used only with the explain failures consent on, and only from the timer.
   */
  explain?: (prompt: string) => Promise<string | null>;
  /** How long one explanation may take. */
  explainMs?: number;
  /** How long a messaging tool waits for Podium. */
  peerCallMs?: number;
  /**
   * Submits text as a prompt in a session, queued behind the turn that runs (`ctx.session.prompt`): how a message from another orchestrator enters.
   * Absent: this reporter takes no part in messaging, whatever the person allowed.
   */
  prompt?: (sessionId: string, id: string, text: string) => Promise<void>;
  /** Where the brain's offline copy and outbox are kept (#1432): `dir` is `~/.podium`. Absent: no copy is kept, as for a reporter that has no home folder. */
  offline?: { fs: OfflineFs; dir: string };
  /**
   * What `memory` mode needs of OpenCode (#1431): whose child a session is (`ctx.session.get`), a synthetic message (`ctx.session.synthetic`, `resume: false`), whether a prompt was submitted by this reporter
   * (a message or notice from Podium, not the person's words) and the status words changing. Absent: this reporter does not make the brain the memory, whatever the option says.
   */
  memory?: Omit<OpenCodeMemoryHost, 'enabled' | 'wanted' | 'reported' | 'report' | 'call' | 'sleep' | 'unreachable' | 'markUnreachable' | 'now'>;
  answering?: { host: Host; consent: Consent; sleep?: (ms: number) => Promise<boolean>; answerMs?: number };
}

/** Resolves with `p`, or rejects after `ms`; the timer is cleared either way so nothing is left running. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

/** Explanations being asked for at once: a run of failures never makes a burst of model calls. */
const EXPLAIN_AT_ONCE = 2;

/** How long a model whose window could not be read waits before it is asked about again. */
const WINDOW_RETRY_MS = 60_000;

/** Batches one last recording send may take: a backlog after an outage, bounded so the end of a session is not held. */
const FINAL_BATCHES = 20;

/** How many answered diff request ids are remembered. */
const DIFFS_KEPT = 200;

/** What `/podium` shows: the counts and notices of every root's transport, added up. */
export interface Summary {
  /** false when any root cannot reach the server, true when one can, null before any report. */
  online: boolean | null;
  liveSessions: number | null;
  serverVersion: string | null;
  /** The server's commit and, for a nightly, its day (#1394): what labels `serverVersion`. */
  serverBuild: string | null;
  serverNightly: string | null;
  sent: number;
  failed: number;
  rejected: number;
  queued: number;
  dropped: number;
  lastError: string | null;
  /** The distinct notices (refused, belongs to someone else, server too old, version mismatch, update available). */
  notices: string[];
  sessions: number;
  /** What `/podium` says about messaging (#987). */
  messaging: { option: boolean; canPrompt: boolean; reported: boolean; serverSays: boolean };
}

/** The callouts held for a TUI part that has not attached; past it only information lines are given up. */
const ADMIN_HELD_MAX = 200;
/** How long after a callout was offered to the TUI part, with no word that it was shown, it is offered again. A report goes out every few seconds, so this is a few reports. */
const ADMIN_OFFER_AGAIN_MS = 10_000;

export const DEFAULTS = { explainMs: 30_000, answerMs: 10_000, idleMs: 60_000, flushMs: 1000, heartbeatMs: 5000, gitEveryMs: 10_000, keepDoneMs: 6 * 3_600_000, closeMs: 1500 } as const;

export class Reporter {
  readonly store: Store = newStore();
  readonly transports = new Map<string, Transport>();
  private readonly named = new Set<string>();
  /**
   * The server is one and the roots are many, and a root that has ended reports no more (the launch placeholder first of all), so what is said of the
   * server comes from the newest reply and never from the first transport (#1462). `answered` took the last accepted report: its reply has the live
   * count and the server's version. `heard` had the last word on the connection, which the footer shows. A refusal of one session alone (another
   * owner's, another harness's) is not one, so it cannot make the footer flap with the other sessions' answers.
   */
  private answered: Transport | null = null;
  private heard: Transport | null = null;
  private readonly gitAt = new Map<string, number>();
  /** Branch reads in flight: a final flush waits for them (within its time limit) so a short-lived run still reports its branch. */
  private readonly gitPending = new Set<Promise<void>>();
  /** The roots whose first report has gone out, or been let go, so only the first one waits for the place read (#1396). */
  private readonly firstSent = new Set<string>();
  /** The place read of each root that is still waiting for git, which its first report waits on (#1396). */
  private readonly placeReads = new Map<string, Promise<void>>();
  /**
   * The first report of each root while it waits for its place read and goes out (#1157). The flush timer starts a tick every second whatever the last
   * one is doing, and the hold lasts up to two, so nothing else may send for that root meanwhile: a report that overtook it would reach the server first
   * with no origin, and the server decides the project from the first report only (SPEC 13.3).
   */
  private readonly firstSends = new Map<string, Promise<void>>();
  private closed = false;
  /** Ids of the latest events folded: a reload can leave two subscriptions open on one reporter, and each would fold every event. */
  private readonly seen = new Set<string>();
  /** The OpenCode version, read from the first `session.created` (it carries `version`). */
  private engineVersion: string | null = null;
  /** Answering from Podium (#858); null when the person has not allowed it or the host cannot do it. */
  private readonly answering: Answering | null;
  private readonly responder: Responder;
  /** The callouts an Admin's reading earned that were shown already (#1034); a notice the server keeps handing over is shown once. */
  private readonly adminSeen = new AdminNoticeSeen();
  /** When each callout that waits for the TUI part's word was last offered to it. */
  private readonly adminOffered = new Map<string, number>();
  /** Callouts the server handed over while no TUI part was attached, kept until one is: the server's list of them is in memory and each reply replaces the last. */
  private readonly adminHeld = new Map<string, AdminNotice>();
  /** Orchestrator messaging (#347); null unless the person allowed it (`PODIUM_PEERS`) and the host can submit a prompt. */
  private readonly peers: Peers | null;
  /** The window per `provider\0model`; `at` is when a missing one was last asked for. */
  private readonly windows = new Map<string, { window: number | null; at: number }>();
  private readonly windowPending = new Set<string>();
  /** Diff requests already taken, so one listed in two replies is read once (#319). */
  private readonly diffsDone: string[] = [];
  private explaining = 0;
  /** The brain's offline copy for each root, in `memory` mode (#1432). */
  private readonly offline: OfflineSessions | null;
  /** `memory` mode's load and search (#1431); null where the host cannot say whose child a session is or add a message. */
  private readonly memory: OpenCodeMemory | null;
  /** The one call to Podium of each root: the brain's tools and memory mode share it, and with it the offline copy that wraps it (the copy keeps the first call it is given). */
  private readonly calls = new Map<string, OfflineCall>();
  /** Until when Podium is remembered as not reached by memory mode's own calls, by root. */
  private readonly downUntil = new Map<string, number>();
  /** File diffs being read: a final flush waits for them, within its time limit. */
  private readonly diffPending = new Set<Promise<void>>();

  constructor(
    private readonly deps: ReporterDeps,
    readonly opts: ReporterOptions,
  ) {
    const a = deps.answering;
    // Also the way a file diff goes back to the server, so it exists with answering off.
    this.responder = new Responder(deps.fetch, { serverUrl: opts.serverUrl }, { now: deps.now, sleep: a?.sleep ?? ((ms) => new Promise<boolean>((r) => setTimeout(() => r(true), ms))) });
    this.answering = a ? new Answering(this.responder, a.host, a.consent, deps.now, deps.log) : null;
    this.offline = deps.offline ? new OfflineSessions({ fs: deps.offline.fs, dir: deps.offline.dir, now: deps.now, mode: () => opts.brain ?? 'off', user: () => opts.userName ?? '', server: () => opts.serverUrl, tell: (line, id) => this.tellConflict(line, id) }) : null;
    this.memory = deps.memory ? new OpenCodeMemory(this.memoryHost(deps.memory)) : null;
    this.peers = opts.peers && deps.prompt ? new Peers({ responder: this.responder, prompt: deps.prompt, notify: deps.notify, now: deps.now, owner: () => opts.userName, machine: () => opts.machine?.name ?? null, callMs: deps.peerCallMs, log: deps.log }) : null;
  }

  /** The placeholder session reported at launch (#1112), while it is open; null before it and after it ended. */
  private launchRoot: string | null = null;
  /** Whether the launch was announced: it is announced once, and never again after the first real session. */
  private announced = false;

  /**
   * Announces this launch to the chat before any session exists (#1112): a placeholder session that has done nothing, so the server lists it in
   * People and agents and keeps it off the wall. It ends when the first real session starts. Nothing is sent from here: the timer sends it.
   */
  announce(cwd: string | null): void {
    if (this.closed || this.announced || [...this.store.roots.values()].some((r) => !isLaunchId(r.id))) return;
    this.announced = true;
    const now = this.deps.now();
    const root = announceRoot(this.store, launchId(globalThis.crypto.randomUUID()), cwd, now, launchName(cwd, 'OpenCode'));
    this.launchRoot = root.id;
    this.refreshGit(root, now);
  }

  /** The first real session has started, so the placeholder has done its work: it ends and the chat lists the real one. */
  private retireLaunch(now: number): void {
    const root = this.launchRoot ? this.store.roots.get(this.launchRoot) : undefined;
    this.launchRoot = null;
    if (!root) return;
    finish(root, now, LAUNCH_ENDED);
    this.queue(root);
  }

  /** Folds one bus event into the store. Synchronous: nothing here waits for the network. */
  handle(ev: BusEvent): void {
    if (this.closed) return;
    if (ev.id) {
      if (this.seen.has(ev.id)) return;
      this.seen.add(ev.id);
      if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value as string);
    }
    const v = ev.type === 'session.created' ? ev.data?.version : null;
    if (typeof v === 'string' && v) this.engineVersion = v;
    const root = apply(this.store, ev, this.deps.now());
    if (ev.type === 'session.step.started') this.wantWindow(ev.data?.model?.providerID, ev.data?.model?.id);
    if (root) {
      if (this.launchRoot && !isLaunchId(root.id)) this.retireLaunch(this.deps.now());
      this.queue(root);
      this.keepTitle(root, ev);
      if (!root.done) {
        this.refreshGit(root, this.deps.now());
        this.remember(root);
      }
    }
  }

  /** Asks for a model's window in the background when it is not known; never throws and never holds up `handle`. */
  private wantWindow(provider: unknown, model: unknown): void {
    const lookup = this.deps.windowOf;
    if (!lookup || typeof provider !== 'string' || typeof model !== 'string' || !provider || !model) return;
    const key = `${provider}\u0000${model}`;
    const now = this.deps.now();
    const known = this.windows.get(key);
    if (this.windowPending.has(key) || (known && (known.window !== null || now - known.at < WINDOW_RETRY_MS))) return;
    this.windowPending.add(key);
    void lookup(provider, model)
      .catch(() => null)
      .then((window) => {
        this.windowPending.delete(key);
        this.windows.set(key, { window, at: now });
        if (window !== null) for (const r of this.store.roots.values()) r.dirty = true;
      });
  }

  /** The line a status view may show: the connection's state, led by what is wrong with the secure connection when something is (#948). Null before any report. */
  statusText(): string | null {
    // Before any reply there is only a connection being tried.
    const t = this.heard ?? (this.transports.values().next().value as Transport | undefined);
    return t ? t.statusText(this.deps.problem?.()?.status) : null;
  }

  /** The connection's counts and notices for `/podium`, added up over the roots. */
  summary(): Summary {
    const ts = [...this.transports.values()];
    const notices = new Set<string>();
    for (const t of ts) for (const n of [t.refusalNotice(), t.rejectNotice(), t.ownerNotice()]) if (n) notices.add(n);
    // The version notices name the server's version, so only the newest reply gives them.
    const last = this.answered;
    for (const n of [last?.versionNotice(), last?.updateNotice()]) if (n) notices.add(n);
    const sum = (f: (t: Transport) => number): number => ts.reduce((a, t) => a + f(t), 0);
    return {
      online: ts.some((t) => t.online === false) ? false : ts.some((t) => t.online === true) ? true : null,
      liveSessions: last?.liveSessions ?? null,
      serverVersion: last?.serverVersion ?? null,
      serverBuild: last?.serverBuild ?? null,
      serverNightly: last?.serverNightly ?? null,
      sent: sum((t) => t.sent),
      failed: sum((t) => t.failed),
      rejected: sum((t) => t.rejected),
      queued: sum((t) => t.queue.length),
      dropped: sum((t) => t.dropped),
      lastError: ts.find((t) => t.lastError)?.lastError ?? null,
      notices: [...notices],
      sessions: this.store.roots.size,
      messaging: { option: this.opts.peers === true, canPrompt: !!this.deps.prompt, reported: ts.some((t) => t.sent > 0), serverSays: ts.some((t) => t.peers) },
    };
  }

  /** What `experimental.idle` lists as still running for a session that went idle (#987). A session this reporter does not know, and a child session, are ignored. */
  background(sessionId: string, jobs: readonly IdleJob[]): void {
    // The root's own list already holds the work of its whole tree; a child that goes idle must not replace it with its own.
    const root = this.store.roots.get(sessionId);
    if (root) setBackground(root, jobs);
  }

  /** `/podium name <text>` typed in a session: names its root. The root's id (to keep the name by), or null when the session is not known. */
  rename(sessionId: string, name: string): string | null {
    const root = this.store.roots.get(this.store.rootOf.get(sessionId) ?? sessionId);
    if (!root) return null;
    root.storedName = name;
    root.dirty = true;
    return root.id;
  }

  /** Asks once for the name a root was given before a reload or restart. A name typed since wins over the one read. */
  private remember(root: Root): void {
    if (this.named.has(root.id)) return;
    this.named.add(root.id);
    void this.deps.loadName?.(root.id).then(
      (name) => {
        if (name && !root.storedName) {
          root.storedName = name;
          root.dirty = true;
        }
      },
      () => undefined,
    );
    // A resumed session gets no `session.created` or `session.renamed`, so the title OpenCode gave it is the one kept. One sent since wins (#1352).
    void this.deps.loadTitle?.(root.id).then(
      (title) => {
        const main = root.sessions.get(root.id);
        if (title && main && !main.title) {
          main.title = title;
          root.dirty = true;
        }
      },
      () => undefined,
    );
  }

  /** Keeps the title OpenCode gives a root (not a child's), so a resume of it can show the title again (#1352). */
  private keepTitle(root: Root, ev: BusEvent): void {
    if (ev.type !== 'session.created' && ev.type !== 'session.renamed') return;
    const title = root.sessions.get(root.id)?.title;
    if (title && ev.data?.sessionID === root.id) this.deps.saveTitle?.(root.id, title);
  }

  /** The sessions this reporter knows, which `ctx.permission.list` is asked about on a reload (it lists one session's requests). */
  sessionIds(): string[] {
    return [...this.store.rootOf.keys()].filter((id) => !isLaunchId(id));
  }

  /** Permissions that were open when the plugin reloaded (`ctx.permission.list`): the bus will not announce them again. */
  recover(items: readonly unknown[]): void {
    for (const p of items as { id?: string; sessionID?: string; action?: string; resources?: string[] }[]) {
      if (p?.id && p.sessionID) this.handle({ type: 'permission.asked', recovered: true, data: { id: p.id, sessionID: p.sessionID, action: p.action, resources: p.resources } });
    }
  }

  private transportOf(root: Root): Transport {
    let t = this.transports.get(root.id);
    if (!t) {
      t = new Transport(this.deps.fetch, { serverUrl: this.opts.serverUrl, heartbeatMs: this.opts.heartbeatMs, version: this.opts.version, build: this.opts.build, nightly: this.opts.nightly }, this.deps.log);
      this.transports.set(root.id, t);
    }
    return t;
  }

  /** Moves the root's new events into its transport's queue. */
  private queue(root: Root): void {
    if (!root.events.length) return;
    this.transportOf(root).enqueue(root.events);
    root.events = [];
  }

  private meta(now: number): ReportMeta {
    const o = this.opts;
    return { now, version: o.version, engineVersion: this.engineVersion ?? o.engineVersion, hostSurface: o.hostSurface, build: o.build, nightly: o.nightly, userName: o.userName, optionName: o.sessionName, machine: o.machine, ...(this.deps.attached?.() ? { attached: true } : {}), fileDiff: o.fileDiff === true, fileDiffPreload: o.fileDiffPreload, activity: o.activityFeed === true, activityOutput: o.activityFeed === true && o.activityOutput === true, backgroundOutput: o.activityFeed === true && o.backgroundOutput === true, fullText: o.fullPrompts === true, sessionRecording: o.sessionRecording === true, peers: o.peers === true && !!this.peers, brain: o.brain ?? 'off', windowOf: (p, m) => (p && m ? (this.windows.get(`${p}\u0000${m}`)?.window ?? null) : null) };
  }

  /** What a report says about answering: what the session takes, and the asks open now while the server takes answers. */
  private respondFor(root: Root, t: Transport): ReportMeta['respond'] {
    // No Answering exists while the person has not allowed answering (index.ts), and the report still says so (#1011).
    if (!this.answering) return { info: RESPOND_OFF, asks: [] };
    return { info: this.answering.info(), asks: this.answering.asks(root, t) };
  }

  private send(root: Root, t: Transport, now: number, force = false): Promise<void> {
    root.dirty = false;
    // The full texts this report carries, by agent, so only those are marked sent when it is accepted.
    let texts: Record<string, { promptText?: string; answerText?: string }> = {};
    const build = (events: Parameters<Parameters<Transport['send']>[0]>[0], brainState?: ReportMeta['brainState']) => {
      const report = buildReport(root, events, { ...this.meta(now), respond: this.respondFor(root, t), ...(brainState ? { brainState } : {}) });
      texts = Object.fromEntries(report.agents.map((a) => [a.id, { promptText: a.promptText, answerText: a.answerText }]));
      return report;
    };
    // With the brain on, the report says what this machine keeps of it (#1693), read from the reporter's own files first.
    const offline = (this.opts.brain ?? 'off') === 'off' ? null : this.offline;
    return t.send(offline ? async (events) => build(events, await offline.report(this.statusParts())) : (events) => build(events), now, force).then((outcome) => {
      // A report that did not get through must go again, and so must one held back for being a large one that only counted (#752).
      if (outcome === 'failed' || outcome === 'refused' || outcome === 'rejected' || outcome === 'held') root.dirty = true;
      if (outcome === 'ok') this.accepted(root, t, texts);
      if (outcome === 'ok' || outcome === 'failed' || outcome === 'refused' || (outcome === 'rejected' && t.rejectReason === 'version')) this.heard = t;
    });
  }

  /** What a report the server took changes: the texts that went out are not sent again, and its reply names the loops watched and the recording's grant. */
  private accepted(root: Root, t: Transport, texts: Record<string, { promptText?: string; answerText?: string }>): void {
    const o = this.opts;
    this.answered = t;
    for (const [id, sent] of Object.entries(texts)) {
      const s = root.sessions.get(id);
      if (!s) continue;
      // Only a text that is still the one the report carried: a newer one goes out next time.
      if (sent.promptText && sent.promptText === s.promptText) s.promptSent = true;
      if (sent.answerText && sent.answerText === s.answerText) s.answerSent = true;
    }
    // With the option off nothing is ever watched (#118). A loop is given output only while it is also watched.
    setWatched(root, o.activityFeed ? t.watch : []);
    setWatchedOutput(root, o.activityFeed && o.activityOutput ? t.watchOutput.filter((id) => root.watched.includes(id)) : []);
    setWatchedBackground(root, o.activityFeed && o.backgroundOutput ? t.watchBackground.filter((id) => root.watched.includes(id)) : []);
    this.takeRecording(root, t.recording);
    this.takeAdminNotices(t);
    // A conflict line that nobody could see yet is offered again (#1686).
    void this.offline?.tellPending();
  }

  /**
   * An Admin read, paused, resumed or removed the messages of one of this person's Podium conversations (#1034): a toast, each once. It is for the person
   * only, never a prompt, a turn or a tool's answer, so the model does not read it, and it does not depend on the messaging option.
   *
   * With a TUI part to confirm (`attached` is given) a callout is offered while the part is attached, again after `ADMIN_OFFER_AGAIN_MS` until `adminShown` says it
   * was shown, and held while none is attached (the server hands it over for minutes, so it is shown when a TUI part comes). Without one it is shown once.
   */
  private takeAdminNotices(t: Transport): void {
    // A line that takes an earlier one's place (#1460): the earlier one is wrong now, so it is neither held nor offered, from this reply or a late one.
    for (const { replaces } of t.adminNotices) {
      if (typeof replaces !== 'string') continue;
      this.adminSeen.add(replaces);
      this.adminHeld.delete(replaces);
      this.adminOffered.delete(replaces);
    }
    const confirms = !!this.deps.attached;
    if (confirms && !this.deps.attached!()) {
      // Held, not dropped: none that was shown (or is held already) is added again. Past the room only information lines go, the oldest first (#1686).
      for (const n of t.adminNotices) if (!this.adminSeen.has(n.id)) this.adminHeld.set(n.id, n);
      for (const [id, n] of this.adminHeld) {
        if (this.adminHeld.size <= ADMIN_HELD_MAX) break;
        if (n.severity === 'info') this.adminHeld.delete(id);
      }
      return;
    }
    const list = [...new Map([...this.adminHeld, ...t.adminNotices.map((n): [string, AdminNotice] => [n.id, n])]).values()];
    this.adminHeld.clear();
    t.adminNotices = [];
    const now = this.deps.now();
    for (const n of list) {
      if (this.adminSeen.has(n.id)) continue;
      const told = this.adminOffered.get(n.id);
      if (confirms && told !== undefined && now - told < ADMIN_OFFER_AGAIN_MS) continue;
      if (!confirms) this.adminSeen.add(n.id);
      else this.adminOffered.set(n.id, now);
      this.deps.notify?.(adminNoticeToast(n), { durationMs: ADMIN_NOTICE_TOAST_MS, id: n.id, admin: true, ...(n.severity ? { severity: n.severity } : {}), ...(typeof n.replaces === 'string' ? { replaces: n.replaces } : {}) });
    }
    for (const id of this.adminOffered.keys()) if (this.adminOffered.size <= 500) break; else this.adminOffered.delete(id);
  }

  /** The TUI part showed the callout `id` (#1051), an Admin's or a conflict's: it is not offered again. */
  adminShown(id: string): void {
    this.adminSeen.add(id);
    this.adminOffered.delete(id);
    void this.offline?.told(id);
  }

  /**
   * A save made offline that could not be applied (#1686): a line for the person only, shown the way an Admin callout is. False while it is not known to have been shown, so it is kept and offered
   * again: with no TUI part attached nobody would see it, and one that is attached says when it did (`adminShown`).
   */
  private tellConflict(line: string, id: string): boolean {
    const say = this.deps.notify;
    if (!say) return false;
    const confirms = !!this.deps.attached;
    if (confirms) {
      if (this.adminSeen.has(id)) return true;
      const told = this.adminOffered.get(id);
      if (!this.deps.attached!() || (told !== undefined && this.deps.now() - told < ADMIN_OFFER_AGAIN_MS)) return false;
      this.adminOffered.set(id, this.deps.now());
    }
    say(line, { durationMs: ADMIN_NOTICE_TOAST_MS, id, admin: true });
    return !confirms;
  }

  /** Takes the server's grant for the recording and tells the owner what changed. Capture needs the owner's option on as well; with it off nothing is captured. */
  private takeRecording(root: Root, grant: RecordingGrant | null): void {
    const out = root.recorder.apply(grant, this.opts.sessionRecording === true);
    if (!grant) return;
    const now = this.deps.now();
    const say = this.deps.notify;
    if (!say) return;
    if (out.started) say(startLine(grant, now));
    if (out.ended === 'stopped') say(stoppedLine(grant, now));
    else if (out.ended === 'limit') say(limitLine(grant));
    if (out.refused) say(refusedLine(grant));
  }

  /** Posts the recording's next batch. A recorder that is closing sends what it has, a bounded number of requests, and then lets go of the queue. */
  private async sendRecording(root: Root, now: number): Promise<void> {
    const rec = root.recorder;
    const rounds = rec.closing ? FINAL_BATCHES : 1;
    for (let i = 0; i < rounds && rec.due(now); i++) {
      const out = rec.nextBatch(now);
      if (!out) break;
      const res = await this.responder.call('POST', `${sessionPath(root.id)}/recording`, out.batch);
      if (res?.status === 200) {
        rec.done(out.count, now);
        let grant: RecordingGrant | null = null;
        try {
          const g = (JSON.parse(res.text) as { recording?: unknown }).recording;
          grant = isRecordingGrant(g) ? g : null;
        } catch {
          // a reply that is not JSON still took the batch
        }
        this.takeRecording(root, grant);
      } else if (res?.status === 403) {
        rec.stop(); // the three yes answers are not all true any more: nothing is stored, nothing is captured
        return;
      } else if (res?.status === 400 || res?.status === 413) {
        rec.drop(out.count, now); // it would never be accepted
        break;
      } else {
        rec.failed(now);
        break;
      }
    }
    if (rec.closing) rec.finish();
  }

  /** Reads the root's branch and changed files in the background when they are stale. Never throws. Keeps a place read it starts, for the first report to wait on (#1396). */
  private refreshGit(root: Root, now: number): void {
    if (!root.cwd || now - (this.gitAt.get(root.id) ?? -Infinity) < DEFAULTS.gitEveryMs) return;
    this.gitAt.set(root.id, now);
    const cwd = root.cwd;
    const run = this.deps.runIn(cwd);
    // One branch read, and the file read waits for it to reuse its top level and HEAD: two git processes fewer (#753).
    const state = readGitState(run, cwd);
    const branch: Promise<void> = state.then(
      (s) => {
        const g = s?.info ?? null;
        if (JSON.stringify(g) !== JSON.stringify(root.git)) {
          root.git = g;
          root.dirty = true;
        }
      },
      () => undefined,
    );
    // Tried even when the branch read gave null: a repository with no commits yet fails that but has files to list. A failed read keeps the last list.
    const files: Promise<void> = state.then((s) => readChanges(run, cwd, root.gitBase, s ?? undefined)).then(
      (c) => {
        if (!c) return;
        root.gitBase = c.base;
        if (JSON.stringify(c.files) !== JSON.stringify(root.files)) {
          root.files = c.files;
          root.dirty = true;
        }
      },
      () => undefined,
    );
    // The root and the repository's name change only when the session moves to another folder, so they are read once per folder.
    const place: Promise<void> = root.placeFor === cwd ? Promise.resolve() : gitPlace(run, cwd).then(
      (p) => {
        root.placeFor = cwd;
        // A folder git does not know answers with the folder and its name, which the report says already: that is no change to send.
        if (p.projectRoot !== (root.place?.projectRoot ?? cwd) || p.repoName !== (root.place?.repoName ?? lastSegment(cwd)) || p.originRepo !== (root.place?.originRepo ?? null)) root.dirty = true;
        root.place = p;
      },
      () => undefined,
    );
    for (const read of [branch, files, place]) {
      this.gitPending.add(read);
      void read.finally(() => this.gitPending.delete(read));
    }
    if (root.placeFor !== cwd) {
      this.placeReads.set(root.id, place);
      void place.finally(() => { if (this.placeReads.get(root.id) === place) this.placeReads.delete(root.id); });
    }
  }

  /** The diffs a reply asked for, each read and answered once. With the option off nothing is read and the list is ignored. */
  private handleDiffs(root: Root, t: Transport): void {
    const list: DiffRequest[] = t.diffs;
    t.diffs = [];
    if (!this.opts.fileDiff) return;
    for (const req of list) {
      if (this.diffsDone.includes(req.id)) continue;
      this.diffsDone.push(req.id);
      if (this.diffsDone.length > DIFFS_KEPT) this.diffsDone.splice(0, this.diffsDone.length - DIFFS_KEPT);
      const answer = this.answerDiff(root, req);
      this.diffPending.add(answer);
      void answer.finally(() => this.diffPending.delete(answer));
    }
  }

  private async answerDiff(root: Root, req: DiffRequest): Promise<void> {
    try {
      const cwd = root.cwd ?? '';
      const reply = await readFileDiff(this.deps.runIn(cwd), cwd, root.gitBase, req.path, root.files);
      await this.responder.call('PUT', `${sessionPath(root.id)}/diffs/${encodeURIComponent(req.id)}`, reply);
    } catch {
      // The console keeps asking while the owner waits; nothing to undo here.
    }
  }

  /** The last TUI part left (#1029): every root that is quiet now is over, and the next tick reports it, without the idle wait. */
  detached(): void {
    if (this.closed) return;
    endQuiet(this.store, this.deps.now(), 'detached');
  }

  /**
   * Reads, for each watched loop, when its shells last printed and, with the output switches on for the loop, the tail of what they printed (#897).
   * Only the file OpenCode itself reported in `shell.created` (`info.file`) is read: it must be a `.out` file, a regular file and not a link, in the
   * folder it names. A finished shell is read once more after it exits and then left alone. A file that is gone or unreadable is no output, never an error.
   */
  private async refreshShells(root: Root): Promise<void> {
    const o = this.opts;
    if (o.activityFeed !== true || !root.watched.length) return;
    for (const s of root.sessions.values()) {
      // A shell is read for any loop above its session that is watched: its output shows in that loop's list too (#1242).
      const chain = loopChain(root, s);
      if (!chain.some((l) => root.watched.includes(l))) continue;
      const detail = o.backgroundOutput === true && chain.some((l) => root.watchedBackground.includes(l));
      for (const sh of s.shells.values()) {
        if (!sh.file || !path.isAbsolute(sh.file) || !sh.file.endsWith('.out') || (sh.exited && sh.settled && (!detail || sh.output !== null))) continue;
        const dir = path.dirname(sh.file);
        if (detail) {
          // A file that has not changed since it was read has nothing new: it is not read, redacted and cut again every tick.
          const seen = await outputTimes(nodeOutputFs, sh.file, dir);
          if (seen.ok && sh.output !== null && sh.lastOutputAt !== null && Math.round(seen.mtimeMs) === sh.lastOutputAt) {
            sh.settled = sh.exited;
            continue;
          }
          const r = await readTail(nodeOutputFs, sh.file, dir);
          if (!r.ok) {
            sh.settled = sh.exited;
            continue;
          }
          if (sh.output !== r.text || sh.lastOutputAt !== Math.round(r.mtimeMs)) root.dirty = true;
          sh.output = r.text;
          sh.outputCutAtStart = r.cutAtStart;
          sh.lastOutputAt = r.size > 0 ? Math.round(r.mtimeMs) : null;
        } else {
          const r = await outputTimes(nodeOutputFs, sh.file, dir);
          if (!r.ok) {
            sh.settled = sh.exited;
            continue;
          }
          const at = r.size > 0 ? Math.round(r.mtimeMs) : null;
          if (at !== sh.lastOutputAt) root.dirty = true;
          sh.lastOutputAt = at;
        }
        sh.settled = sh.exited;
      }
    }
  }

  /**
   * One pass of the flush timer: finish quiet roots, then send what is due. Resolves when this pass's sends have
   * settled, which only the timer's caller waits on, never `handle`.
   */
  async tick(): Promise<void> {
    if (this.closed) return;
    const now = this.deps.now();
    sweep(this.store, now, this.opts.idleMs, this.deps.attached?.() ?? false);
    // What a watched loop's shells have printed, read from the files OpenCode reported, before the reports are built (#897).
    await Promise.all([...this.store.roots.values()].map((root) => this.refreshShells(root)));
    const sends: Promise<void>[] = [];
    for (const root of [...this.store.roots.values()]) {
      this.queue(root);
      if (!root.done) this.refreshGit(root, now);
      const t = this.transportOf(root);
      if (root.done && !root.dirty && t.queue.length === 0) {
        this.forget(root, now);
        continue;
      }
      // A first report still held for its place read goes out on its own; this tick sends nothing past it (#1157).
      if (!this.firstSends.has(root.id) && t.due(now, root.dirty)) {
        // A session's first report waits for its place read, up to the cap, so it carries the origin the server decides the project from (#1396). The launch placeholder (#1112) is announced before any session exists, so it never waits.
        const wait = this.firstSent.has(root.id) || isLaunchId(root.id) ? null : (this.placeReads.get(root.id) ?? null);
        this.firstSent.add(root.id);
        sends.push(this.sendAfter(root, wait, () => this.send(root, t, now)));
      }
    }
    await Promise.all(sends);
    await Promise.all([...this.store.roots.values()].map((root) => this.sendRecording(root, now)));
    if (this.peers) {
      // A real session first: the placeholder (#1112) only refuses what a real one did not take.
      const roots = [...this.store.roots.values()].sort((a, b) => Number(isLaunchId(a.id)) - Number(isLaunchId(b.id)));
      for (const root of roots) this.peers.take(root, this.transportOf(root));
      await this.responder.flush();
    }
    for (const root of this.store.roots.values()) this.handleDiffs(root, this.transportOf(root));
    this.explainNew();
    // After the reports, so each root's reply has been read: start waiting for answers and act on what was handed over.
    // Bounded: a call into OpenCode that never returns must not hold up the next report or the other roots.
    if (this.answering) await Promise.all([...this.store.roots.values()].map((root) => withTimeout(this.answering!.drive(root, this.transportOf(root)), this.deps.answering?.answerMs ?? DEFAULTS.answerMs).catch(() => undefined)));
  }

  /**
   * Asks the model to explain each failure that has no explanation, when the person allowed it. Called from the timer, never from `handle`, and
   * never awaited: the call is bounded by a time limit and its failure is swallowed. The prompt is built from the redacted failure record only.
   */
  private explainNew(): void {
    const ask = this.deps.explain;
    if (!this.opts.explainFailures || !ask) return;
    for (const root of this.store.roots.values()) {
      for (const s of root.sessions.values()) {
        // Only an agent's failure reaches a report, as in Claude Code; the root session's would be explained for nobody (#1012).
        if (s.id === root.id) continue;
        // Nor an agent that finished normally after a failing call: its report carries no failure (#1021).
        if (s.end !== 'failed' && s.end !== 'aborted') continue;
        const f = s.failure;
        if (!f || f.explanation || s.explainedAt === f.at) continue;
        if (this.explaining >= EXPLAIN_AT_ONCE) return;
        s.explainedAt = f.at;
        this.explaining++;
        void withTimeout(ask(explainPrompt(f, 'OpenCode')), this.deps.explainMs ?? DEFAULTS.explainMs)
          .then((text) => {
            const explanation = excerpt(text, 400);
            // Only if it is still the failure that was asked about.
            if (explanation && s.failure?.at === f.at) {
              s.failure = { ...s.failure, explanation };
              root.dirty = true;
            }
          })
          .catch(() => undefined)
          .finally(() => this.explaining--);
      }
    }
  }

  /** Whether the messaging tools are offered: the person allowed it, and the host can submit a prompt. */
  get messaging(): boolean {
    return this.peers !== null;
  }

  /**
   * Whether the model is offered the messaging tools now (#987): the person allowed it and Podium has said, in the last reply to some session,
   * that it takes part. Claude Code's mod shows its tools on the same word. The tools come and go with it (`ctx.tool.reload`).
   */
  get offersMessaging(): boolean {
    // The launch placeholder's word does not count (#1112): it is no session a tool could run in, and its transport outlives it until it is forgotten.
    return this.peers !== null && [...this.transports].some(([id, t]) => t.peers && !isLaunchId(id));
  }

  /**
   * A messaging tool's call (`podium_peers`, `podium_send`, `podium_request_access`, `podium_chat_read`) from the session it ran in. A call from a subagent's
   * session is refused: only an orchestrator takes part. The answer is the tool's text, never a thrown error.
   */
  async peerTool(name: PeerToolName, sessionId: string, input: unknown): Promise<string> {
    const peers = this.peers;
    if (!peers) return 'Not taking part. Orchestrator messaging is off on this machine.';
    const rootId = this.store.rootOf.get(sessionId);
    const root = rootId ? this.store.roots.get(rootId) : undefined;
    return peers.tool(name, root, root ? this.transportOf(root) : undefined, !!root && root.id !== sessionId, input);
  }

  /**
   * Whether the model is offered the brain's tools (#1401, SPEC 13.7): the machine's `brain` option is not `off`, and some real session has reported (the launch placeholder is no session a tool could
   * run in). With the option off they are never offered, and a host cannot take them back once they are, so the server refuses a call after the console turns the brain off.
   */
  get offersBrain(): boolean {
    return (this.opts.brain ?? 'off') !== 'off' && [...this.transports].some(([id, t]) => t.sent > 0 && !isLaunchId(id));
  }

  /** One of the brain's tools (`core/brainTools.ts` holds what each does), from the session it ran in: refused from a subagent's session and while the brain is not on for the session. The answer is text, never a thrown error. */
  async brainTool(name: BrainToolName, sessionId: string, input: unknown): Promise<string> {
    const rootId = this.store.rootOf.get(sessionId);
    const root = rootId ? this.store.roots.get(rootId) : undefined;
    const t = root ? this.transportOf(root) : undefined;
    const on = !!root && !!t && !root.done && (this.opts.brain ?? 'off') !== 'off' && t.sent > 0;
    // In `memory` mode a call that cannot reach Podium is answered from the offline copy, and a save waits in the outbox (#1432, SPEC 13.12).
    const call = on ? this.callOf(root!) : null;
    const offline = on && call ? (this.offline?.for(root!.id, call) ?? null) : null;
    return runBrainTool(name, input, {
      subagent: !!root && root.id !== sessionId,
      io: on && call ? { sessionId: root!.id, call: offline?.call ?? call } : null,
      off: (prefix) => `${prefix} The brain is off on this machine (PODIUM_BRAIN), or the session has not reported yet or has ended.`,
    });
  }

  /**
   * The one call to Podium of a root, with its own deadline (OpenCode's hooks and tools have none): the brain's tools and `memory` mode use it. A root whose connection is backing off is not asked. The load and the search
   * of memory mode are not tried again for 30 seconds after Podium was not reached, so a stopped server costs one deadline and not one for each prompt, and the offline copy answers at once.
   */
  private callOf(root: Root): OfflineCall {
    let call = this.calls.get(root.id);
    if (!call) {
      call = async (method, path, body, waitMs) => {
        const t = this.transports.get(root.id);
        const own = isOwnMemoryPath(path);
        if ((t && t.online === false && this.deps.now() < t.nextAttemptAt) || (own && (this.downUntil.get(root.id) ?? 0) > this.deps.now())) return 'unreachable';
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<'unanswered'>((resolve) => {
          timer = setTimeout(() => resolve('unanswered'), waitMs ?? this.deps.peerCallMs ?? BRAIN_CALL_WAIT_MS);
        });
        try {
          const out = (await Promise.race([this.responder.call(method, path, body), limit])) ?? 'unreachable';
          if (own) this.downUntil.set(root.id, out === 'unreachable' || out === 'unanswered' || connectFailed(out) ? this.deps.now() + UNREACHABLE_MS : 0);
          return out;
        } finally {
          clearTimeout(timer);
        }
      };
      this.calls.set(root.id, call);
    }
    return call;
  }

  /**
   * Sends once `wait` has answered, or after the hold's cap. With a place read to wait for, this is the root's first report: it is kept in `firstSends`
   * until it has gone, so no other tick or memory-mode report sends past it (#1157).
   */
  private sendAfter(root: Root, wait: Promise<void> | null, send: () => Promise<void>): Promise<void> {
    if (!wait) return holdForPlace(null).then(send);
    const first: Promise<void> = holdForPlace(wait)
      .then(send)
      .finally(() => {
        if (this.firstSends.get(root.id) === first) this.firstSends.delete(root.id);
      });
    this.firstSends.set(root.id, first);
    return first;
  }

  /** A first report of a root, now and waited for: the session must be known to Podium before a load can name it. One already on its way, or held for its place read, is waited for. */
  private async reportNow(rootId: string): Promise<void> {
    const root = this.store.roots.get(rootId);
    if (!root || root.done) return;
    const t = this.transportOf(root);
    // Checked again after every wait, so a tick that started holding meanwhile is waited for too: nothing may overtake a held first report (#1157).
    let held: Promise<void> | undefined;
    do {
      if (t.sent === 0) await t.idle();
      held = this.firstSends.get(root.id);
      if (held) await held;
    } while (held);
    if (t.sent > 0) return;
    this.queue(root);
    // Like the tick's first report, this one waits for the place read (up to its cap), so it carries the origin the server decides the project from (#1396).
    const wait = this.firstSent.has(root.id) ? null : (this.placeReads.get(root.id) ?? null);
    this.firstSent.add(root.id);
    await this.sendAfter(root, wait, () => this.send(root, t, this.deps.now(), true));
  }

  /** What memory mode needs of this reporter (#1431): its roots, their calls and the clock, and what OpenCode gives. */
  private memoryHost(h: NonNullable<ReporterDeps['memory']>): OpenCodeMemoryHost {
    return {
      ...h,
      enabled: () => this.opts.brain === 'memory',
      wanted: (id) => this.opts.brain === 'memory' && !isLaunchId(id) && !!this.store.roots.get(id) && !this.store.roots.get(id)!.done,
      reported: (id) => (this.transports.get(id)?.sent ?? 0) > 0,
      report: (id) => this.reportNow(id),
      call: (id) => {
        const root = this.store.roots.get(id);
        if (!root) return null;
        const call = this.callOf(root);
        return this.offline?.for(id, call)?.call ?? call;
      },
      sleep: (ms) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref?.()),
      unreachable: (id) => (this.downUntil.get(id) ?? 0) > this.deps.now(),
      markUnreachable: (id) => void this.downUntil.set(id, this.deps.now() + UNREACHABLE_MS),
      now: () => this.deps.now(),
    };
  }

  /** The `context` hook of a request (#1431): puts the load, when there is one, in front of its messages. Never throws and never changes anything on a failure. */
  async memoryContext(c: { sessionID: string; messages: unknown[] }): Promise<void> {
    await this.memory?.context(c).catch(() => undefined);
  }

  /** The `prompt` hook of a person's prompt (#1431): its matches go in as a synthetic message. Never throws and never changes the prompt. */
  async memoryPrompt(p: { sessionID: string; messageID: string; text: string }): Promise<void> {
    await this.memory?.prompt(p).catch(() => undefined);
  }

  /** The status words of the brain as the last answer left them (#1431): `live brain`, `offline copy, <date>`, or null. */
  memoryWords(): string | null {
    return this.memory?.status() ?? null;
  }

  /** The text of the prompt footer: the connection's status, and the brain's words after it when the brain is the session's memory. */
  slotText(): string | null {
    const text = this.statusText();
    return text ? statusLine(text, this.memoryWords()) : text;
  }

  /** What the footer's line is made of, for the report (#1693); null before there is a connection to name. */
  private statusParts(): { base: string; words: string | null } | null {
    const base = this.statusText();
    return base ? { base, words: this.memoryWords() } : null;
  }

  /** `/podium allow|decline|deliver <id>` typed in a session, and the waiting requests `/podium` lists. */
  async answerRequest(sessionId: string, answer: 'allow' | 'decline' | 'deliver', arg: string): Promise<string> {
    const rootId = this.store.rootOf.get(sessionId);
    const root = rootId ? this.store.roots.get(rootId) : undefined;
    if (!this.peers) return 'Orchestrator messaging is not on in this session, so nothing can be answered here. Answer in Podium > My reporters.';
    return this.peers.answer(root, root ? this.transportOf(root) : undefined, answer, arg);
  }

  /** The requests waiting for the person, one line each; empty when none or messaging is off. */
  waitingRequests(): string {
    return this.peers?.openLine() ?? '';
  }

  /** The `plan` tool: names the plan of the orchestrator that called it. A subagent's call changes nothing. */
  namePlan(sessionId: string, input: unknown): string {
    const root = this.store.roots.get(sessionId);
    if (!root) return 'Not named. Only the orchestrator names the plan.';
    const plan = setTitle(root.plan, input);
    if (plan === root.plan) return 'Not named. Give a short title.';
    root.plan = plan;
    root.dirty = true;
    return `Named the plan: ${plan.toolTitle}.`;
  }

  /** Drops a done root that has stayed quiet for a long while, so a busy server process does not grow without end. */
  private forget(root: Root, now: number): void {
    if (now - root.lastAt < DEFAULTS.keepDoneMs) return;
    for (const id of root.sessions.keys()) this.store.rootOf.delete(id);
    this.store.roots.delete(root.id);
    this.transports.delete(root.id);
    this.offline?.forget(root.id);
    this.memory?.forget(root.id);
    this.calls.delete(root.id);
    this.downUntil.delete(root.id);
    this.gitAt.delete(root.id);
    this.firstSent.delete(root.id);
    this.placeReads.delete(root.id);
    this.firstSends.delete(root.id);
  }

  /** The plugin is cleaning up: end every open root and send one last report each, waiting no longer than `closeMs` in all. */
  async close(closeMs: number = DEFAULTS.closeMs): Promise<void> {
    if (this.closed) return;
    const now = this.deps.now();
    for (const root of this.store.roots.values()) {
      finish(root, now, 'shutdown');
      root.recorder.close();
    }
    this.closed = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, closeMs);
    });
    const flush = async (): Promise<void> => {
      await Promise.all([...this.gitPending, ...this.diffPending]);
      const last = async (root: Root): Promise<void> => {
        this.queue(root);
        const t = this.transportOf(root);
        // A first report held for its place read, or a report on its way, goes first (#1157): the transport takes one at a time, so a last report sent
        // beside it would be refused as busy and the session would never end, and one sent past a held first report would reach the server with no origin.
        await this.firstSends.get(root.id);
        await t.idle();
        // The last report of a closing plugin is never held back (#752).
        if (root.dirty && now >= t.nextAttemptAt) await this.send(root, t, now, true);
      };
      await Promise.all([...this.store.roots.values()].map(last));
      await Promise.all([...this.store.roots.values()].map((root) => this.sendRecording(root, now)));
    };
    try {
      await Promise.race([flush(), limit]);
    } finally {
      clearTimeout(timer);
    }
  }
}
