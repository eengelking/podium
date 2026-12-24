// One session's sync of the brain with Claude Code's memory files (#1409, SPEC 13.5 "When a sync runs", "What the person is told", "Links between memories"), over the shared engine (`core/brainSyncEngine.ts`) and Claude Code's
// format and host adapters. This is the reporter's side of it, and what it decides is when:
//
//  - at a session's start (the SessionStart hook's `startup`, `resume` or `fork`, never `compact` or `clear`), once for the session, in the background, for the orchestrator only: nothing waits for it, so no turn is held;
//  - when the model calls `podium_brain_sync`: it waits for the answer at most `TOOL_WAIT_MS`, and a call that comes while a sync runs gets that sync's answer (or says it is still running);
//  - after a save of the model's own (`podium_brain_save`), as a sync of its own, because the server's reply carries no memory text to write and the engine writes the file with every one of its guards; only when this
//    session's own sync ran, so a folder that does not sync (the person's direction is off, the mode is `memory`, no state) is never written;
//  - at the end of a session, as a courtesy, BEFORE the final report (the server refuses a sync once that report marks the session done) and inside the first part of the time the session's end leaves: calls stop at the
//    cutoff, so the engine unwinds and lets go of the folder's lock at once, and nothing is said.
//
// There is no file watcher. One sync runs at a time in the session; two sessions are told apart by the folder's lock (`syncState.ts`). The reporter never states the person's direction: `brain-off` is a quiet nothing.
// What the person is told (a toast and a transcript line, never sent to the model) is the sync's report, and a line that Claude Code does not load the files while its auto memory is off.
import { raceDeadline } from '../../core/brainMemory.ts';
import { SUBAGENT_BRAIN } from '../../core/brainTools.ts';
import { runSync, syncReport, type SyncIo } from '../../core/brainSyncEngine.ts';
import type { SyncCount, SyncFs, SyncSummary } from '../../core/brainSyncEngineTypes.ts';
import { secretPatternNames } from '../../core/diffRedact.ts';
import type { PeerCallOutcome } from '../../core/peerTools.ts';
import { sessionPath } from '../../core/respond.ts';
import { claudeCodeMemoryFormat } from './memoryFormat.ts';
import { linkEdits } from './syncLinks.ts';
import type { HostSyncState } from './syncState.ts';

/** How long the model's call waits for a sync: a hook has 10 seconds. A longer sync goes on in the background, and its report reaches the person. */
export const TOOL_WAIT_MS = 8_000;
/** How long a sync at the start waits for the session's first report, which a call to Podium needs (the session must be known). It waits in the background, so no turn is held. */
const REPORT_WAIT_MS = 10_000;
/** One call to Podium. */
const CALL_WAIT_MS = 8_000;
/** The most links saves of one sync. The save route is held to 20 a minute for the session, which the model's own saves share: some of them are left for the model. */
export const LINK_SAVES_MAX = 15;
/** The most of its other folders a plan says are gone. */
const MISSING_MAX = 100;

const NO_SYNC = "Not done. The brain is not syncing memory files on this machine (the reporter's brain option is not sync), or the session is not live.";
const STILL = 'The sync is still running (a first sync of many files takes a while). It goes on in the background and your person is told what it did. Do not start another; call podium_brain_sync again in a minute for a new one.';
const FAILED = 'Not done. The sync could not finish. /podium shows the connection.';
const NO_FOLDER = "Not done. This session's memory folder could not be found, so nothing was synced.";

/** What a person is told when Claude Code's auto memory is off and a sync wrote files: they are written, and are not read. */
export const AUTO_MEMORY_OFF =
  "Claude Code's auto memory is off for this session, so Claude Code does not load the memory files Podium wrote. They are in the memory folder. Turn auto memory on (the autoMemoryEnabled setting) if you want Claude Code to read them.";

/** Whether a call was a save that Podium took: a new memory or a change that changed something (not a list of similar memories, a refusal or a save that waits in the outbox). */
export function tookSave(method: string, path: string, out: PeerCallOutcome): boolean {
  if (out === 'unreachable' || out === 'unanswered' || out.status < 200 || out.status >= 300) return false;
  if (!(method === 'POST' && path.endsWith('/brain/memories')) && !(method === 'PUT' && path.includes('/brain/memories/'))) return false;
  try {
    const b = JSON.parse(out.text) as { ok?: unknown; similar?: unknown; queued?: unknown; created?: unknown; changed?: unknown };
    return b.ok === true && b.similar === undefined && b.queued !== true && (b.created === true || b.changed !== false);
  } catch {
    return false;
  }
}

/** The folder a session syncs, with its file access and its state file. */
export interface SyncPlace {
  root: string;
  /** What the console calls the folder ("The podium memory folder"): the project's name, never a path. */
  label?: string;
  fs: SyncFs;
  state: HostSyncState;
}

export interface SyncSessionHost {
  /** The machine's `brain` option is `sync` and there is a session. */
  wanted(): boolean;
  /** The session has not ended: a tool and a start sync only while it is live; the end's courtesy does not need it. */
  live(): boolean;
  sessionId(): string | null;
  /** Whether the session has reported to Podium, so that a call can name it. */
  reported(): boolean;
  /** Makes a report now; it may take as long as a report does. */
  report(): Promise<void>;
  /** One call to Podium, giving up after `waitMs`. */
  call(method: 'GET' | 'POST' | 'PUT', path: string, body: unknown, waitMs: number): Promise<PeerCallOutcome>;
  /** The folder of this session's project, or null when it cannot be worked out. */
  place(): Promise<SyncPlace | null>;
  /** Whether Claude Code's auto memory is off by the environment (`CLAUDE_CODE_DISABLE_AUTO_MEMORY`). The system prompt's own section says it too, later (`nativeMemory`). */
  autoMemoryOff(): Promise<boolean>;
  sleep(ms: number): Promise<unknown>;
  /** The engine's clock, in milliseconds. */
  now(): Promise<number>;
  /** A notice for the person only; it never goes to the model. */
  notify(text: string): void;
}

/** What one sync gave: the words for the model, and the summary (null when no sync was made). */
export interface SyncOutcome {
  text: string;
  summary: SyncSummary | null;
}

type Kind = 'start' | 'tool' | 'save' | 'end';

export class SyncSession {
  private running: Promise<SyncOutcome> | null = null;
  /** A save came while a sync ran: one more follows it. */
  private again = false;
  /** The SessionStart hook said this session starts (or resumes): the sync waits for the session to be known. */
  private armed = false;
  private startedFor: string | null = null;
  /** This session's own sync ran: its folder syncs, so a memory the model saves is written to its file. */
  private syncs = false;
  /** Whether Claude Code's auto memory is off, as the environment or the system prompt's section said; null when not known yet. */
  private nativeOff: boolean | null = null;
  /** Files were written and the person has not yet been told that Claude Code may not load them. */
  private owed = false;
  private toldNative = false;

  constructor(private readonly host: SyncSessionHost) {}

  /** The SessionStart hook: only a start or a resume syncs. A `compact` or a `clear` is the same session's context built again. */
  begin(source: unknown): void {
    if (source !== 'startup' && source !== 'resume' && source !== 'fork') return;
    this.armed = true;
    this.launch();
  }

  /** Starts the sync of a start, once for the session, when the hook has said so and the session is there (whichever comes first). Never waited for. */
  launch(): void {
    const id = this.host.sessionId();
    if (!this.armed || !id || this.startedFor === id || !this.host.wanted() || !this.host.live()) return;
    this.armed = false;
    this.startedFor = id;
    void this.sync('start');
  }

  /** `podium_brain_sync`: a subagent is refused in the other brain tools' words; the orchestrator's call waits for the sync, or for what is left of the tool's wait. */
  async tool(subagent: boolean): Promise<string> {
    if (subagent) return SUBAGENT_BRAIN;
    if (!this.host.wanted() || !this.host.live()) return NO_SYNC;
    const out = await raceDeadline(this.sync('tool'), TOOL_WAIT_MS, (ms) => this.host.sleep(ms));
    return out === 'timeout' ? STILL : out.text;
  }

  /** A memory the model saved: written to its file by a sync of its own, when this session's folder syncs. A save during a sync is followed by one more. */
  afterSave(): void {
    if (!this.host.wanted() || !this.host.live()) return;
    // A sync that runs now may be the session's first, which is not yet known to sync: the save waits for it, and the follow-up is made only if it did.
    if (this.running) this.again = true;
    else if (this.syncs) void this.sync('save');
  }

  /** The end of a session: a courtesy sync that gives up at `until` (the engine's clock) and says nothing. Only when this session's own sync ran and none is running. Never throws. */
  async courtesy(until: number): Promise<void> {
    if (!this.syncs || this.running || !this.host.wanted() || until - (await this.host.now()) < 100) return;
    await this.sync('end', until);
  }

  /** The system prompt's `memory` section says whether Claude Code's auto memory is on (its text is null when it is off). A person owed that word is told it now. */
  nativeMemory(on: boolean): void {
    this.nativeOff = !on;
    if (on) this.owed = false;
    else this.tellNative();
  }

  private tellNative(): void {
    if (!this.owed || this.toldNative || this.nativeOff !== true) return;
    this.owed = false;
    this.toldNative = true;
    this.host.notify(`Podium: ${AUTO_MEMORY_OFF}`);
  }

  /** One sync at a time: a call that comes while one runs is given that one. */
  private sync(kind: Kind, cutoff?: number): Promise<SyncOutcome> {
    if (this.running) {
      if (kind === 'save') this.again = true;
      return this.running;
    }
    const run: Promise<SyncOutcome> = this.execute(kind, cutoff).finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        this.afterSave();
      }
    });
    this.running = run;
    return run;
  }

  private async execute(kind: Kind, cutoff: number | undefined): Promise<SyncOutcome> {
    try {
      const id = this.host.sessionId();
      if (!id || !this.host.wanted() || (kind !== 'end' && !this.host.live())) return { text: NO_SYNC, summary: null };
      if (!this.host.reported() && kind !== 'end') await raceDeadline(this.host.report(), REPORT_WAIT_MS, (ms) => this.host.sleep(ms));
      if (!this.host.reported()) return { text: syncReport({ ...EMPTY, reason: 'unreachable' }), summary: null };
      const place = await this.host.place();
      if (!place) return { text: NO_FOLDER, summary: null };
      const folderId = await place.state.folderIdFor(place.root);
      // The folders of this machine whose paths are gone: a moved folder is a new id, and the old one is listed for the person to re-link (SPEC 13.5, #1411).
      const missing: string[] = [];
      for (const o of (await place.state.others(folderId).catch(() => [])).slice(0, MISSING_MAX)) if ((await place.fs.stat(o.path)).kind === 'none') missing.push(o.folderId);
      const io: SyncIo = {
        harness: 'claudecode',
        folderId,
        root: place.root,
        ...(place.label === undefined ? {} : { label: place.label }),
        ...(missing.length > 0 ? { missing } : {}),
        includeGlobal: (await place.state.read(folderId))?.includeGlobal ?? false,
        format: claudeCodeMemoryFormat,
        fs: place.fs,
        state: place.state,
        scan: secretPatternNames,
        now: () => Date.now(),
        // The cutoff is on the host's clock; the engine reads its own, so the time left is carried over.
        ...(cutoff === undefined ? {} : { deadline: Date.now() + (cutoff - (await this.host.now())) }),
        call: async (method, route, body) => {
          const left = cutoff === undefined ? CALL_WAIT_MS : Math.min(CALL_WAIT_MS, cutoff - (await this.host.now()));
          return left <= 0 ? 'unreachable' : this.host.call(method, `${sessionPath(id)}/brain/sync${route}`, body, left);
        },
      };
      const summary = await runSync(io);
      if (summary.ran && summary.direction !== null) this.syncs = true;
      const linked = kind === 'end' ? 0 : await this.link(id, io, summary);
      const text = `${syncReport(summary)}${linked > 0 ? ` Made ${linked} related link${linked === 1 ? '' : 's'} from [[name]] in the files.` : ''}`;
      if (kind !== 'end') await this.tell(summary, text);
      return { text, summary };
    } catch {
      return { text: FAILED, summary: null };
    }
  }

  /**
   * `[[name]]` links of what the sync wrote or uploaded become `related` edges, through the save route (`links`, which is idempotent and makes no new version), only at `both` (a reporter at Read, or set to pull, changes
   * nothing in the brain), at most `LINK_SAVES_MAX` memories, and quietly: a refusal, a stale version or a server that does not answer leaves the rest as text. Returns how many memories were linked.
   */
  private async link(id: string, io: SyncIo, summary: SyncSummary): Promise<number> {
    if (summary.direction !== 'both' || summary.links.length === 0) return 0;
    let made = 0;
    try {
      for (const e of (await linkEdits(io, summary.links)).slice(0, LINK_SAVES_MAX)) {
        const path = `${sessionPath(id)}/brain/memories/${encodeURIComponent(e.memoryId)}`;
        const out = await this.host.call('PUT', path, { version: e.version, links: e.to.map((to) => ({ kind: 'related', id: to })) }, CALL_WAIT_MS);
        if (out === 'unreachable' || out === 'unanswered') break;
        if (out.status >= 200 && out.status < 300) made++;
        // A version that moved, a memory that is gone and the like are that memory's alone; a spent rate or a refusal of the brain ends the rest.
        else if (out.status === 429 || out.status === 403) break;
      }
    } catch {
      // links are an extra: the sync itself is done
    }
    return made;
  }

  /** What a person is told of a sync that did something: its report, and that Claude Code may not load the files it wrote. Nothing for a sync with nothing to say. */
  private async tell(summary: SyncSummary, text: string): Promise<void> {
    const c = summary.counts;
    // Only what changed or needs the person. `notUploaded`, `unreadable` and `left` are steady states that come back at every session start; they are in the tool's answer and not told again.
    const did = CHANGED.some((k) => c[k] > 0) || (summary.reason !== null && summary.reason !== 'folder') ||summary.conflicts.length > 0 || summary.secrets.length > 0 || summary.shrunk.length > 0 || summary.awaiting !== null;
    if (!summary.ran || !did) return;
    const files = c.written + c.merged + c.removed > 0;
    if (files && this.nativeOff === null && (await this.host.autoMemoryOff().catch(() => false))) this.nativeOff = true;
    const native = files && this.nativeOff === true && !this.toldNative;
    if (native) this.toldNative = true;
    else if (files && this.nativeOff === null) this.owed = true;
    this.host.notify(`Podium: ${text}${native ? ` ${AUTO_MEMORY_OFF}` : ''}`);
  }
}

/** The counts that mean the sync changed something or that something needs the person. */
const CHANGED: SyncCount[] = ['written', 'pushed', 'merged', 'imported', 'converged', 'adopted', 'removed', 'trashed', 'dropped', 'conflicts', 'held', 'refused'];

const EMPTY: SyncSummary = {
  ran: false, reason: null, direction: null, counts: { written: 0, pushed: 0, merged: 0, imported: 0, converged: 0, adopted: 0, removed: 0, trashed: 0, dropped: 0, conflicts: 0, notUploaded: 0, unreadable: 0, left: 0, held: 0, refused: 0 },
  conflicts: [], skipped: [], secrets: [], shrunk: [], awaiting: null, notices: [], links: [],
};
