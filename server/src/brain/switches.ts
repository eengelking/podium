// The brain's switches (#1395, SPEC 13.1): what decides whether a session has the brain, and how far. Four things must allow it, and the answer is the lowest of them:
// 1. a person is behind the session (a session with no person never has the brain, whatever else is on),
// 2. the Admin's `brain` flag,
// 3. the reporter's own `brain` option, set on the machine and sent in each report (`off`, `sync` or `memory`),
// 4. the mode the person set for that reporter in My reporters (`off` until they turn it on).
// A call that fails the first is refused `no-person`, any other `brain-off`, both 403 (SPEC 13.11). Nothing here deletes data: turning a switch off stops the calls and keeps every memory.
// What a report said (the option, and which reporter and person sent it) is held in memory and read again from the next report, so a server that has just started knows nothing of a
// session's option until it reports, and refuses until then rather than guess.
import { lowerBrainMode, type BrainMode } from '../../../plugin/core/protocol.js';
import type { BrainAccess, BrainAccessApi } from '../storage/types.js';

/** The most sessions held, so a flood of ids cannot grow the map without end; the oldest is forgotten first and is known again by its next report. */
const MAX_SESSIONS = 5000;

type BrainRefusalCode = 'brain-off' | 'no-person' | 'read-only';

/** A refused brain call: `error` is in words the model can be shown (SPEC 13.11). */
export interface BrainRefusal {
  ok: false;
  status: 403;
  code: BrainRefusalCode;
  error: string;
}

export interface BrainGrant {
  ok: true;
  /** `sync` or `memory`: the lowest of the machine's option and the person's mode. */
  mode: Exclude<BrainMode, 'off'>;
  reporterKey: string;
  personId: number;
  /** What the person let this reporter's agents do (#1401): `read` until they choose `readwrite` in My reporters. */
  access: BrainAccess;
}

export const NO_PERSON_WORDS = 'The brain is for a person: this session has no person behind it.';
/** What a model is shown when a session that may only read tries to save, delete, check, vote or flag (SPEC 13.11). */
const READ_ONLY_WORDS = "The brain is read-only for this machine: its person has set it to Read in My reporters, so nothing can be saved, changed, deleted, checked, voted on or flagged. Searching and opening memories still work. Ask your person to choose Read and write.";
const ADMIN_OFF_WORDS = 'The brain is off: the Podium Admin has not turned it on.';
const OPTION_OFF_WORDS = "The brain is off on this machine: set the reporter's brain option to sync or memory.";
const MODE_OFF_WORDS = 'The brain is off for this machine: its person has not turned it on in My reporters.';
const OPTION_UNKNOWN_WORDS = 'The brain is off until this reporter next reports what its machine allows.';

interface Held {
  reporterKey: string | null;
  personId: number | null;
  option: BrainMode | null;
}

export class BrainSwitches {
  private readonly sessions = new Map<string, Held>();
  /** The option each reporter last stated, by reporter key, for My reporters. */
  private readonly options = new Map<string, BrainMode>();

  constructor(
    private readonly store: BrainAccessApi,
    /** The Admin's `brain` flag, read at every call so a change stops the calls at once. */
    private readonly flagOn: () => boolean,
    /** Called when a reporter's stated option became known or changed, so open consoles read My reporters again (#1395). It carries nothing. */
    private readonly changed: () => void = () => {},
  ) {}

  /** Notes one accepted report: who sent it, the reporter it came from and the option it stated (absent from a reporter older than the brain, which has it off). True when the reporter has just stated `off`. */
  noteReport(sessionId: string, from: { reporterKey: string | null; personId: number | null; option: BrainMode | undefined }): boolean {
    const option = from.option ?? null;
    this.sessions.delete(sessionId); // re-insert, so the oldest entry is the one forgotten at the cap
    this.sessions.set(sessionId, { reporterKey: from.reporterKey, personId: from.personId, option });
    if (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value as string);
    if (from.reporterKey && option !== null) {
      const before = this.options.get(from.reporterKey);
      this.options.set(from.reporterKey, option);
      // Only a first statement or a different one is news: every report states the option again, and none of those may wake a console.
      if (before !== option) this.changed();
      // Newly `off`, the first statement since a restart included: what the reporter said of its brain before is to be dropped (#1693).
      return option === 'off' && before !== 'off';
    }
    return false;
  }

  /** A session that ended or was deleted. */
  forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** What a reporter last stated its machine allows; null when it has not since the server started. */
  optionOf(reporterKey: string): BrainMode | null {
    return this.options.get(reporterKey) ?? null;
  }

  /** The admin's switch, for a page that says why the brain is off. */
  adminOn(): boolean {
    return this.flagOn();
  }

  /** What a reporter's sessions do: the lowest of the Admin's switch, its machine's option and its person's mode. `off` for any that is missing. */
  effective(personMode: BrainMode, option: BrainMode | null): BrainMode {
    return this.flagOn() && option !== null ? lowerBrainMode(option, personMode) : 'off';
  }

  /** The refusal of a write by a session that may only read, or null when it may write (#1401). The access is the person's own choice, read by `decide`. */
  writeRefusal(grant: BrainGrant): BrainRefusal | null {
    return grant.access === 'readwrite' ? null : { ok: false, status: 403, code: 'read-only', error: READ_ONLY_WORDS };
  }

  /**
   * Whether this session may use the brain now, and how far. `ownerId` is the person the session belongs to as the server stored it, never anything the caller sent.
   * The first switch that is off decides the refusal: no person, then the Admin's, the machine's and the person's.
   */
  async decide(sessionId: string, ownerId: number | null): Promise<BrainGrant | BrainRefusal> {
    const refuse = (code: BrainRefusalCode, error: string): BrainRefusal => ({ ok: false, status: 403, code, error });
    if (ownerId === null) return refuse('no-person', NO_PERSON_WORDS);
    if (!this.flagOn()) return refuse('brain-off', ADMIN_OFF_WORDS);
    const held = this.sessions.get(sessionId);
    // A session whose report this server has not seen since it started (or that is not a reporter's) has stated no option.
    if (!held || held.reporterKey === null || held.personId !== ownerId || held.option === null) return refuse('brain-off', OPTION_UNKNOWN_WORDS);
    if (held.option === 'off') return refuse('brain-off', OPTION_OFF_WORDS);
    const set = await this.store.modeOf(held.reporterKey);
    // The mode is the person's own: a row another person set for this key is not this person's choice.
    const mode = set.personId === ownerId ? set.mode : 'off';
    if (mode === 'off') return refuse('brain-off', MODE_OFF_WORDS);
    const lowest = lowerBrainMode(held.option, mode);
    if (lowest === 'off') return refuse('brain-off', MODE_OFF_WORDS);
    return { ok: true, mode: lowest, reporterKey: held.reporterKey, personId: ownerId, access: set.access };
  }

  /**
   * Whether the agents of a reporter may act as maintainer of a project: the person allowed it for this reporter and project, and is still a maintainer of it (leaving the project ends the role and
   * the permission, SPEC 13.3). `isMaintainer` is the project store's answer, so the role is decided in one place.
   */
  async agentMayMaintain(reporterKey: string, personId: number, projectId: number, isMaintainer: (projectId: number, personId: number) => Promise<boolean>): Promise<boolean> {
    return (await this.store.agentMayAct(reporterKey, projectId, personId)) && (await isMaintainer(projectId, personId));
  }
}
