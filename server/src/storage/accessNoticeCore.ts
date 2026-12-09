// The notices of a change to who can read a project (#1433, SPEC 13.13, DECISIONS 83), once for every adapter. A change that gives or takes access to a project (a person added to or removed from a group, a person created in
// a group, a project assigned to or removed from a group, a maintainer appointed or removed) is recorded with who is told of it, in the same transaction as the change. Who is told: the person whose access changed (once, worded
// to them, even when they are a maintainer, and told when they keep access another way), and the project's maintainers from before the change and from after it; a side with no maintainer counts the members and the Admins in
// its place. The person who made the change is never told. An adapter writes `AccessNoticeDb`, one plain query for each method; nothing here names a database. The stores are wrapped, so every way in is covered.
import type { ChangeBy } from './rows.js';
import type { AccessNoticeApi, PeopleStoreApi, ProjectStoreApi } from './types.js';
import type {
  AccessNoticeAction, AccessNoticeKind, AccessNoticeOwed, DbAccessNotice, DbAccessNoticeOwed,
} from './accessNoticeRows.js';
import { ACCESS_NOTICE_OWED_MAX, ACCESS_NOTICE_SHOWN_MS, accessNoticeSeverity, toAccessNotice } from './accessNoticeRows.js';

/** The queries the access notices need. The order of rows is the one named. */
export interface AccessNoticeDb {
  /** The projects a group is assigned to (the group need not be live), by id, with their names. */
  projectsOfGroup(groupId: number): Promise<{ id: number; name: string }[]>;
  /** The projects a person reaches through a group that is not archived, whether or not their token is revoked, by id. */
  projectsOfPerson(personId: number): Promise<{ id: number; name: string }[]>;
  projectName(projectId: number): Promise<string | undefined>;
  groupName(groupId: number): Promise<string | undefined>;
  personName(personId: number): Promise<string | undefined>;
  /** The maintainers of a project: members (through a group that is not archived) whose token is not revoked, who were appointed or are Admins, by id. */
  maintainerIds(projectId: number): Promise<number[]>;
  /** The members of a project (through a group that is not archived) whose token is not revoked, by id. */
  memberIds(projectId: number): Promise<number[]>;
  /** The Admins whose token is not revoked, by id. */
  adminIds(): Promise<number[]>;
  /** The people of a group whose token is not revoked, by id. */
  groupMemberIds(groupId: number): Promise<number[]>;
  /** The name of a group that is not archived, other than none, through which the person is a member of the project: the first by name, or undefined. */
  accessVia(personId: number, projectId: number): Promise<string | undefined>;
  /** The id of the newest `group_changes` line of this action for the group and person, or undefined. */
  lastGroupChange(groupId: number, personId: number, action: string): Promise<number | undefined>;
  insertNotice(n: Omit<DbAccessNotice, 'seq'>): Promise<number>;
  insertTold(noticeSeq: number, personId: number, kind: AccessNoticeKind, keepsName: string | null): Promise<void>;
  /** The notices told to a person raised after `since`, newest first (by time, then the later insertion first). */
  toldSince(personId: number, since: number, limit: number): Promise<DbAccessNoticeOwed[]>;
  /** Removes who was told of the notices raised before `t`; the notices stay. Returns how many. */
  deleteToldBefore(t: number): Promise<number>;
}

const unique = (ids: readonly number[]): number[] => [...new Set(ids)];

/** What is read before a change and compared with what is read after it, for one project. */
interface Before {
  projectId: number;
  projectName: string;
  maintainers: number[];
  members: number[];
  /** Whether each person asked about had access before. */
  had: Map<number, boolean>;
}

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};

export function accessNoticesOver(db: AccessNoticeDb): { api: AccessNoticeApi; core: AccessNoticeCore } {
  const core = new AccessNoticeCore(db);
  const api: AccessNoticeApi = {
    async owedTo(personId, now) {
      checkTime(now);
      const rows = await db.toldSince(personId, now - ACCESS_NOTICE_SHOWN_MS, ACCESS_NOTICE_OWED_MAX);
      return rows.map((r): AccessNoticeOwed => {
        const n = toAccessNotice(r);
        const kind = r.kind as AccessNoticeKind;
        const keepsName = kind === 'person' ? r.told_keeps_name : n.keepsName;
        return { ...n, kind, keepsName, severity: accessNoticeSeverity(n.action, kind, keepsName !== null) };
      });
    },
    async sweep(now) {
      checkTime(now);
      return db.deleteToldBefore(now - ACCESS_NOTICE_SHOWN_MS);
    },
  };
  return { api, core };
}

export class AccessNoticeCore {
  constructor(private readonly db: AccessNoticeDb) {}

  private async before(projectId: number, name: string, people: readonly number[]): Promise<Before> {
    const [maintainers, members] = await Promise.all([this.db.maintainerIds(projectId), this.db.memberIds(projectId)]);
    const had = new Map<number, boolean>();
    for (const p of people) had.set(p, (await this.db.accessVia(p, projectId)) !== undefined);
    return { projectId, projectName: name, maintainers, members, had };
  }

  /** The projects a group gives access to, read before a change, with what to compare after it. `people` are those whose access is asked about (the group's people for an assignment). */
  async snapshotGroup(groupId: number, people: readonly number[] | null): Promise<Before[]> {
    const out: Before[] = [];
    for (const p of await this.db.projectsOfGroup(groupId)) out.push(await this.before(p.id, p.name, people ?? (await this.db.groupMemberIds(groupId))));
    return out;
  }

  /** The projects a person reaches, read before their token is revoked or restored or they are deleted. */
  async snapshotPerson(personId: number): Promise<Before[]> {
    const out: Before[] = [];
    for (const p of await this.db.projectsOfPerson(personId)) out.push(await this.before(p.id, p.name, [personId]));
    return out;
  }

  /** The projects a group is assigned to, to keep a line in the record of each (an archive and an unarchive). */
  projectsOfGroup(groupId: number): Promise<{ id: number; name: string }[]> {
    return this.db.projectsOfGroup(groupId);
  }

  /** A line in a project's record that tells nobody (the group's own notice does): the group's id and its name at the time, who did it, and how many people it reaches. */
  async line(p: { id: number; name: string }, x: { action: 'group-archived' | 'group-unarchived'; group: { id: number; name: string }; by: ChangeBy; now: number; people: number }): Promise<void> {
    checkTime(x.now);
    await this.db.insertNotice({
      t: x.now, action: x.action, project_id: p.id, project_name: p.name, group_id: x.group.id, group_name: x.group.name, person_id: null, person_name: null, by_id: x.by.id, by_name: x.by.name.slice(0, 80),
      affected: x.people, kept: 0, keeps_name: null, change_id: (await this.db.lastGroupChange(x.group.id, 0, x.action === 'group-archived' ? 'archived' : 'unarchived')) ?? null,
    });
  }

  async snapshotProject(projectId: number, people: readonly number[]): Promise<Before[]> {
    const name = await this.db.projectName(projectId);
    return name === undefined ? [] : [await this.before(projectId, name, people)];
  }

  /**
   * Writes one notice for a project and who is told of it, from what was read before and what is read now. `subjects` are the people whose access changed (they are told, worded to them); `gained` is true when the change
   * gives access and false when it takes it. A change that left every subject as they were (they had access before, or have none now) writes nothing.
   */
  async record(b: Before, x: { action: AccessNoticeAction; gained: boolean; subjects: readonly number[]; group: { id: number; name: string } | null; person: number | null; by: ChangeBy; now: number; changeId?: number | null; gone?: boolean; personName?: string }): Promise<void> {
    checkTime(x.now);
    // The people whose access really changed: a person who had it and has it, or had none and has none, is not one, except that a person who lost one way and kept another is told so.
    const nowVia = new Map<number, string | undefined>();
    for (const s of x.subjects) nowVia.set(s, await this.db.accessVia(s, b.projectId));
    // A maintainer appointed or removed keeps the person's access to the project, so the person is told whatever they had.
    const roleOnly = x.action === 'maintainer-appointed' || x.action === 'maintainer-removed';
    const changed = roleOnly ? [...x.subjects] : x.subjects.filter((s) => (x.gained ? !b.had.get(s) && nowVia.get(s) !== undefined : b.had.get(s) === true));
    if (changed.length === 0) return;
    // Only a person who lost one way in has a way left to name.
    const keepable = !x.gained && !roleOnly;
    const kept = !keepable ? [] : changed.filter((s) => nowVia.get(s) !== undefined);
    const single = x.person ?? (changed.length === 1 ? changed[0]! : null);
    const subjectName = single === null ? null : (x.personName ?? (await this.db.personName(single)) ?? null);
    const seq = await this.db.insertNotice({
      t: x.now, action: x.action, project_id: b.projectId, project_name: b.projectName, group_id: x.group?.id ?? null, group_name: x.group?.name ?? null, person_id: single, person_name: subjectName,
      by_id: x.by.id, by_name: x.by.name.slice(0, 80), affected: changed.length - kept.length, kept: kept.length, keeps_name: single !== null && keepable ? (nowVia.get(single) ?? null) : null, change_id: x.changeId ?? null,
    });
    const [admins, maintainersAfter, membersAfter] = await Promise.all([this.db.adminIds(), this.db.maintainerIds(b.projectId), this.db.memberIds(b.projectId)]);
    const side = (maintainers: readonly number[], members: readonly number[]): { id: number; kind: AccessNoticeKind }[] =>
      maintainers.length > 0 ? maintainers.map((id) => ({ id, kind: 'maintainer' as const })) : unique([...members, ...admins]).map((id) => ({ id, kind: members.includes(id) ? ('member' as const) : ('admin' as const) }));
    const told = new Map<number, { kind: AccessNoticeKind; keeps: string | null }>();
    for (const t of [...side(b.maintainers, b.members), ...side(maintainersAfter, membersAfter)]) if (t.id !== x.by.id && !told.has(t.id)) told.set(t.id, { kind: t.kind, keeps: null });
    // The person is told once, worded to them, whatever else they are; a person who made the change to themselves is not told it.
    for (const s of changed) if (s !== x.by.id && x.gone !== true) told.set(s, { kind: 'person', keeps: keepable ? (nowVia.get(s) ?? null) : null });
    // A person who is deleted is told nothing, and is not in the rows of who is told. Nor is anyone deleted in the same call (several people are deleted at once): who was told is read from before the change.
    if (x.gone === true) {
      for (const s of x.subjects) told.delete(s);
      for (const id of [...told.keys()]) if ((await this.db.personName(id)) === undefined) told.delete(id);
    }
    for (const [personId, t] of [...told].sort((a, c) => a[0] - c[0])) await this.db.insertTold(seq, personId, t.kind, t.keeps);
  }

  lastChange(groupId: number, personId: number, action: string): Promise<number | undefined> {
    return this.db.lastGroupChange(groupId, personId, action);
  }

  groupName(groupId: number): Promise<string | undefined> {
    return this.db.groupName(groupId);
  }

  groupMembers(groupId: number): Promise<number[]> {
    return this.db.groupMemberIds(groupId);
  }

  async personName(personId: number): Promise<string | undefined> {
    return this.db.personName(personId);
  }

  async maintainers(projectId: number): Promise<number[]> {
    return this.db.maintainerIds(projectId);
  }
}

type Tx = <T>(fn: () => Promise<T>) => Promise<T>;
/**
 * `base` with some of its methods replaced. A store may be a class instance, whose methods live on its prototype, so a spread would lose them: this answers every other property from `base` itself, with its methods bound to it.
 */
function overriding<T extends object>(base: T, over: Partial<T>): T {
  return new Proxy(base, {
    get(target, key) {
      if (Object.hasOwn(over, key)) return (over as Record<PropertyKey, unknown>)[key];
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
const asArray = (groups: number | readonly number[] | null | undefined): number[] => (groups == null ? [] : typeof groups === 'number' ? [groups] : [...groups]);

/**
 * The people store with the notices of #1433 written in the transaction of each change that gives or takes a project: a person put in a group, taken out of one, or created in groups. Everything else is the store's own.
 * `tx` is the storage's transaction, which a call inside one joins.
 */
export function peopleWithAccessNotices(people: PeopleStoreApi, core: AccessNoticeCore, tx: Tx): PeopleStoreApi {
  const SERVER: ChangeBy = { name: 'Podium', id: null };
  return overriding(people, {
    createPerson: (rawName, groups, now, by) =>
      tx(async () => {
        const ids = asArray(groups);
        const at = now ?? Date.now();
        const befores = new Map<number, Awaited<ReturnType<AccessNoticeCore['snapshotGroup']>>>();
        for (const g of ids) befores.set(g, await core.snapshotGroup(g, []));
        const made = await people.createPerson(rawName, groups, now, by);
        const done = new Set<number>();
        for (const g of made.groups) {
          for (const b of befores.get(g.id) ?? []) {
            if (done.has(b.projectId)) continue;
            done.add(b.projectId);
            await core.record({ ...b, had: new Map([[made.person.id, false]]) }, { action: 'person-created', gained: true, subjects: [made.person.id], group: g, person: made.person.id, by: by ?? { name: 'Podium', id: null }, now: at });
          }
        }
        return made;
      }),
    addToGroup: (personId, groupId, now, by) =>
      tx(async () => {
        const before = await core.snapshotGroup(groupId, [personId]);
        const out = await people.addToGroup(personId, groupId, now, by);
        if (out?.changed) {
          const change = await core.lastChange(groupId, personId, 'added');
          for (const b of before) await core.record(b, { action: 'person-added', gained: true, subjects: [personId], group: { id: groupId, name: out.groupName }, person: personId, by: by ?? { name: 'Podium', id: null }, now: now ?? Date.now(), changeId: change });
        }
        return out;
      }),
    revoke: (id, now, by) =>
      tx(async () => {
        const before = await core.snapshotPerson(id);
        const out = await people.revoke(id, now, by);
        if (out) for (const b of before) await core.record(b, { action: 'person-revoked', gained: false, subjects: [id], group: null, person: id, by: by ?? SERVER, now: now ?? Date.now() });
        return out;
      }),
    restore: (id, now, by) =>
      tx(async () => {
        const before = await core.snapshotPerson(id);
        const out = await people.restore(id, now, by);
        if (out) for (const b of before) await core.record(b, { action: 'person-restored', gained: true, subjects: [id], group: null, person: id, by: by ?? SERVER, now: now ?? Date.now() });
        return out;
      }),
    rotate: (id, now, by) =>
      tx(async () => {
        const was = await people.getPerson(id);
        const before = was?.revokedAt != null ? await core.snapshotPerson(id) : [];
        const out = await people.rotate(id, now, by);
        // A new token restores a person whose token was revoked.
        if (out) for (const b of before) await core.record(b, { action: 'person-restored', gained: true, subjects: [id], group: null, person: id, by: by ?? SERVER, now: now ?? Date.now() });
        return out;
      }),
    deleteMany: (ids, now, by) =>
      tx(async () => {
        const names = new Map<number, string>();
        const before = new Map<number, Awaited<ReturnType<AccessNoticeCore['snapshotPerson']>>>();
        for (const id of ids) {
          const name = await core.personName(id);
          if (name !== undefined) names.set(id, name);
          before.set(id, await core.snapshotPerson(id));
        }
        const out = await people.deleteMany(ids, now, by);
        for (const p of out) for (const b of before.get(p.id) ?? []) await core.record(b, { action: 'person-deleted', gained: false, subjects: [p.id], group: null, person: p.id, by: by ?? SERVER, now: now ?? Date.now(), gone: true, personName: names.get(p.id) ?? p.name });
        return out;
      }),
    deleteGroup: (id, now, by) =>
      tx(async () => {
        const name = await core.groupName(id);
        const projects = await core.projectsOfGroup(id);
        const out = await people.deleteGroup(id, now, by);
        if (out && name !== undefined) for (const p of projects) await core.line(p, { action: 'group-archived', group: { id, name }, by: by ?? SERVER, now: now ?? Date.now(), people: out.length });
        return out;
      }),
    unarchiveGroup: (id, now, by) =>
      tx(async () => {
        const out = await people.unarchiveGroup(id, now, by);
        if (out) for (const p of await core.projectsOfGroup(id)) await core.line(p, { action: 'group-unarchived', group: out, by: by ?? SERVER, now: now ?? Date.now(), people: (await core.groupMembers(id)).length });
        return out;
      }),
    removeFromGroup: (personId, groupId, now, by) =>
      tx(async () => {
        const before = await core.snapshotGroup(groupId, [personId]);
        const out = await people.removeFromGroup(personId, groupId, now, by);
        if (out?.changed) {
          const change = await core.lastChange(groupId, personId, 'removed');
          for (const b of before) await core.record(b, { action: 'person-removed', gained: false, subjects: [personId], group: { id: groupId, name: out.groupName }, person: personId, by: by ?? { name: 'Podium', id: null }, now: now ?? Date.now(), changeId: change });
        }
        return out;
      }),
  });
}

/** The project store with the notices written for a group assigned or removed, and a maintainer appointed or removed. */
export function projectsWithAccessNotices(projects: ProjectStoreApi, core: AccessNoticeCore, tx: Tx): ProjectStoreApi {
  const SERVER: ChangeBy = { name: 'Podium', id: null };
  return overriding(projects, {
    assignGroup: (id, groupId, now, by) =>
      tx(async () => {
        const members = await core.groupMembers(groupId);
        const before = await core.snapshotProject(id, members);
        const out = await projects.assignGroup(id, groupId, now, by);
        if (out.changed) for (const b of before) await core.record(b, { action: 'group-assigned', gained: true, subjects: members, group: { id: groupId, name: out.groupName }, person: null, by: by ?? SERVER, now });
        return out;
      }),
    unassignGroup: (id, groupId, now, by) =>
      tx(async () => {
        const members = await core.groupMembers(groupId);
        const before = await core.snapshotProject(id, members);
        const out = await projects.unassignGroup(id, groupId, now, by);
        if (out.changed) for (const b of before) await core.record(b, { action: 'group-removed', gained: false, subjects: members, group: { id: groupId, name: out.groupName }, person: null, by: by ?? SERVER, now });
        return out;
      }),
    appoint: (id, personId, now, by) =>
      tx(async () => {
        const before = await core.snapshotProject(id, []);
        const out = await projects.appoint(id, personId, now, by);
        if (out.changed) for (const b of before) await core.record(b, { action: 'maintainer-appointed', gained: true, subjects: [personId], group: null, person: personId, by: by ?? SERVER, now });
        return out;
      }),
    unappoint: (id, personId, now, by) =>
      tx(async () => {
        const before = await core.snapshotProject(id, []);
        const out = await projects.unappoint(id, personId, now, by);
        if (out.changed) for (const b of before) await core.record(b, { action: 'maintainer-removed', gained: false, subjects: [personId], group: null, person: personId, by: by ?? SERVER, now });
        return out;
      }),
  });
}
