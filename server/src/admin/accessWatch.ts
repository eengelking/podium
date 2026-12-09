// The join, read and leave alert's two calls (#1433, SPEC 13.13, DECISIONS 83): which of an Admin's acts gave a person access to a project, and which took it away. The store keeps the windows and raises the alert
// (`accessAlerts.gained` and `lost`); this says what each act did, from the projects a person reaches before it and after it. Only an Admin's own acts count, so the routes that make them call this and nothing
// else does. The time is injected, so a test controls the clock. The notices of an access change are not here: the stores write them in the change's own transaction.
import { MAX_PAGE_SIZE, type PersonMembership } from '../storage/rows.js';
import type { AccessGain, AccessVia } from '../storage/accessAlertRows.js';
import type { PeopleStoreApi, ProjectStoreApi, Storage } from '../storage/types.js';

/** Who made the change, as the routes name them: a person's id and name, or the admin secret (no id). */
export interface WatchBy {
  id: number | null;
  name: string;
}

/** The projects each person reached before an act, by person id. A person with no entry was not asked about. */
export type Reach = Map<number, Set<number>>;

/** How one act gave access: the way in, and the group it came through when there is one. */
export interface WatchHow {
  by: WatchBy;
  via: AccessVia | ((personId: number) => AccessVia);
  group: { id: number; name: string } | null;
}

export class AccessWatch {
  constructor(
    private readonly storage: { people: PeopleStoreApi; projects: ProjectStoreApi; accessAlerts: Storage['accessAlerts'] },
    private readonly now: () => number,
    /** Called when an alert was raised, so the people told of it read their notices again. */
    private readonly raised: () => void = () => {},
  ) {}

  /** The projects each person reaches now. */
  async reach(ids: readonly number[]): Promise<Reach> {
    const out: Reach = new Map();
    for (const id of new Set(ids)) out.set(id, new Set((await this.storage.projects.projectsOf(id)).map((p) => p.id)));
    return out;
  }

  /** The people of a group who are Admins now (a token not revoked, in Administrators): the only ones whose access an alert is about. Every page of them. */
  async adminsOf(groupId: number): Promise<number[]> {
    const out: number[] = [];
    for (let page = 1; ; page++) {
      const got = await this.storage.people.membersOfGroup(groupId, { page, pageSize: MAX_PAGE_SIZE });
      for (const m of got.rows as PersonMembership[]) if (m.revokedAt === null && m.inAdministrators) out.push(m.id);
      if (page * got.pageSize >= got.total) return out;
    }
  }

  /** Every Admin whose token is not revoked, for an act that reaches people through a group that cannot be read until it is done (an unarchive). */
  async allAdmins(): Promise<number[]> {
    const group = await this.storage.people.administratorsGroupId();
    return group === null ? [] : this.adminsOf(group);
  }

  /**
   * What the act changed for each person in `before`: a window opens for each project that is new to a person who is an Admin now, and closes for each project that is gone. A person who is not an Admin has no
   * window to open, and one who has no window has none to close (the store ignores it), so this only decides what changed.
   */
  async settle(before: Reach, how: WatchHow): Promise<void> {
    const after = await this.reach([...before.keys()]);
    const gains: AccessGain[] = [];
    const losses: { personId: number; projectId: number }[] = [];
    for (const [personId, was] of before) {
      const now = after.get(personId) ?? new Set<number>();
      for (const projectId of now) if (!was.has(projectId) && (await this.storage.people.isAdministrator(personId))) gains.push({ personId, projectId, via: typeof how.via === 'function' ? how.via(personId) : how.via, groupId: how.group?.id ?? null, groupName: how.group?.name ?? null, by: how.by });
      for (const projectId of was) if (!now.has(projectId)) losses.push({ personId, projectId });
    }
    await this.apply(gains, losses);
  }

  /** A person who reached these projects can reach none, whatever groups they are in: their token was revoked or they were deleted. */
  async lostAll(before: Reach): Promise<void> {
    const losses: { personId: number; projectId: number }[] = [];
    for (const [personId, was] of before) for (const projectId of was) losses.push({ personId, projectId });
    await this.apply([], losses);
  }

  /** A person was made an Admin's own creation: every project they reach is a way in, if they are an Admin. */
  async created(personId: number, how: WatchHow): Promise<void> {
    if (!(await this.storage.people.isAdministrator(personId))) return;
    await this.settle(new Map([[personId, new Set<number>()]]), how);
  }

  private async apply(gains: AccessGain[], losses: { personId: number; projectId: number }[]): Promise<void> {
    const at = this.now();
    if (gains.length > 0) await this.storage.accessAlerts.gained(gains, at);
    if (losses.length > 0 && (await this.storage.accessAlerts.lost(losses, at)).length > 0) this.raised();
  }
}
