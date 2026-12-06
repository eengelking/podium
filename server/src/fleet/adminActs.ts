// An Admin stopping or deleting something of a person's (a recording, stored activity, a session, their token, a reporter) tells that person (#1078,
// PROJECT.md "An Admin Never Reads in Silence"). Two places, both content-free: a record on the person's `act:` thread, shown on their Chat overview
// until they have seen it, and a callout in each of their live reporter sessions (the report reply carries it, to the person only, never to the model).
// The act is recorded first, so a failure to record stops the act and none goes unrecorded.
import type { AdminReadKind } from '../storage/types.js';


/** The kinds of an Admin's act on a person's things. */
export type AdminActKind = Extract<AdminReadKind, 'recording_stopped' | 'recording_deleted' | 'activity_deleted' | 'session_deleted' | 'access_revoked' | 'person_deleted' | 'reporter_removed' | 'respond_refused' | 'group_renamed'>;

/** Every thread of these records starts with this. */
export const ACT_PREFIX = 'act:';
/** The thread a person's records of these acts are kept under. */
export const actThread = (ownerId: number): string => `${ACT_PREFIX}${ownerId}`;

/** The Admin who acted: the name shown, and the Admin's `people.id`, null for the admin secret (#1284). */
export interface AdminRef {
  name: string;
  id: number | null;
}

export interface ActDeps {
  mark(thread: string, admin: AdminRef, kind: AdminActKind, people: number[]): Promise<unknown>;
  tell(sessionId: string, text: string): void;
  sessionsOf(ownerId: number): string[];
  sessionOf(sessionId: string): Promise<{ name: string; owner: string | null; ownerId: number | null } | null>;
}

/** What the callout says after the Admin's name. `what` is the session's name, or for a reporter the words that name it (`your reporter ed-mbp`, `3 of your reporters`). */
const WORDS: Record<AdminActKind, (what: string, machine?: string) => string> = {
  recording_stopped: (n) => `stopped the recording of your session ${n}`,
  recording_deleted: (n) => `deleted the recording of your session ${n}`,
  activity_deleted: (n) => `deleted the stored activity of your session ${n}`,
  session_deleted: (n) => `deleted your session ${n}`,
  access_revoked: () => 'revoked your Podium access',
  person_deleted: () => 'deleted your Podium account',
  respond_refused: (n, machine) => `tried to respond to your session ${n} and was refused. You can allow it${machine ? ` for ${machine}` : ''} in My reporters`,
  group_renamed: (what) => `renamed ${what || 'one of your groups'}`,
  reporter_removed: (what) => `removed ${what || 'your reporter'} from the Reporters list`,
};

export class AdminActs {
  constructor(private readonly deps: ActDeps) {}

  /** `admin` did `kind` to a session. Tells the session's owner; nothing for a session with no owner or one that is gone, or the Admin's own. */
  async onSession(admin: AdminRef, kind: AdminActKind, sessionId: string, machine?: string): Promise<void> {
    const s = await this.deps.sessionOf(sessionId);
    if (!s?.owner || s.ownerId === null) return;
    await this.told(admin, kind, { id: s.ownerId, name: s.owner }, s.name, machine);
  }

  /** `admin` did `kind` to something of `owner`'s that is not a session: their access, their account, a reporter (`what`). */
  onPerson(admin: AdminRef, kind: AdminActKind, owner: { id: number; name: string }, what = ''): Promise<void> {
    return this.told(admin, kind, owner, what);
  }

  private async told(admin: AdminRef, kind: AdminActKind, owner: { id: number; name: string }, what: string, machine?: string): Promise<void> {
    if (admin.id !== null && admin.id === owner.id) return;
    // A deleted person has nothing to show a record on, so only their live sessions are told.
    if (kind !== 'person_deleted') await this.deps.mark(actThread(owner.id), admin, kind, [owner.id]);
    const text = `${admin.name} (an Admin) ${WORDS[kind](what, machine)}.`;
    for (const id of this.deps.sessionsOf(owner.id)) this.deps.tell(id, text);
  }
}
