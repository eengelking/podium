// The logic of the project store (#1396), once for every adapter. An adapter writes `ProjectDb`, one plain query for each method below, and
// `projectStoreOver` builds the store from it. Nothing here names a database or holds a statement: the rules (what a name may be, which name finds
// which project, who is a maintainer, what is recorded for #1433), the ordering and the paging are the same code on every adapter.
import { randomUUID } from 'node:crypto';
import { SERVER_CHANGE, searchOf, type ChangeBy, type ListIn, type Paged, type PageIn, type Picks } from './rows.js';
import {
  DIRECTORIES_OFFERED, DIRECTORY_MAX, DIRECTORY_RULES_MAX, LAST_NAME_WORDS, MAINTAINER_SORTS, PROJECT_GROUP_SORTS, PROJECT_SORTS, REPO_NAME_WORDS, RULE_SORTS, TYPED_NAME_WORDS,
  ProjectError, compareText, found, holdsMemoriesWords, isRepoName, isTypedName, pageIn, pagedOf, repoKey, repoNameOf,
  type DirectoryRuleRow, type MaintainAsk, type MemberProject, type ProjectChangeKind, type ProjectChangeRow, type ProjectDetail, type ProjectGroupRow, type ProjectListRow, type ProjectMaintainerRow,
  type MembershipAction, type ProjectPick, type ProjectRecordRow, type ProjectRow, type SessionProject, type SessionStart,
} from './projectRows.js';
import type { LogRequest } from './brainRows.js';
import { toAccessAlert, type DbAccessAlert } from './accessAlertRows.js';
import type { DbAccessNotice } from './accessNoticeRows.js';
import type { ProjectStoreApi } from './types.js';

export interface DbProject { id: number; name: string; created_at: number }
export interface DbName { name_key: string; name: string; project_id: number; added_at: number }
export interface DbAssigned { project_id: number; id: number; name: string; assigned_at: number; people: number }
export interface DbMember { id: number; name: string }
/** A maintainer of a project: `appointed` is 1 for a row an Admin made, `admin` 1 for a member in Administrators. Only members whose token is not revoked are listed. */
export interface DbMaintainer { project_id: number; person_id: number; name: string; appointed: number; admin: number; appointed_at: number | null; by_name: string | null }
/** An ask to maintain with the name its person has now. `made_when_no_maintainer` is 1 or 0. */
export interface DbAsk { id: string; project_id: number; person_id: number; person_name: string; created_at: number; ended_at: number | null; how_ended: string | null; made_when_no_maintainer: number }
export interface DbAppointment { person_id: number; name: string | null }
export interface DbChange { id: number; t: number; kind: string; project_id: number; project_name: string; group_id: number | null; group_name: string | null; person_id: number | null; person_name: string | null; by_id: number | null; by_name: string }
/** One touch of a project memory in the memory log, with the name of its person now. `memory_id` is null for a touch of a personal memory (a session load names none). */
export interface DbTouch { seq: number; t: number; act: string; memory_id: string | null; person_id: number | null; person_name: string | null; agent_name: string | null; memory_name: string | null; request_id: string | null; detail_json: string | null }
export interface DbRule { directory: string; project_name: string; created_at: number }
export interface DbSession { project_id: number | null; name: string | null }

/** A touch's version and request words. The reason a flag was cleared is in the same JSON and is not for a project's record (DECISIONS 95). */
function touchDetail(json: string | null): { version: number | null; request: LogRequest | null } {
  const d = json === null ? {} : (JSON.parse(json) as { version?: number; request?: LogRequest });
  return { version: d.version ?? null, request: d.request ?? null };
}

/** The queries the project store needs. Each is one statement (or two for a count and its rows); the order of rows is the one named. */
export interface ProjectDb {
  /** One transaction; a call made inside one that is open joins it. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  /** Every project, by id. */
  projects(): Promise<DbProject[]>;
  project(id: number): Promise<DbProject | undefined>;
  insertProject(name: string, now: number): Promise<number>;
  renameProject(id: number, name: string): Promise<void>;
  /** Deletes the project; its names, groups and appointments go with it and a session that held it keeps none. */
  deleteProject(id: number): Promise<void>;
  /** The names of one project, or of every project when `projectId` is null: by when each was added, then by key. */
  names(projectId: number | null): Promise<DbName[]>;
  /** The project a name key belongs to. */
  nameOwner(key: string): Promise<number | undefined>;
  insertName(key: string, name: string, projectId: number, now: number): Promise<void>;
  deleteName(key: string): Promise<void>;
  moveName(key: string, projectId: number): Promise<void>;
  /** The groups assigned to one project, or to every project: by project, then group id. */
  assigned(projectId: number | null): Promise<DbAssigned[]>;
  assignedAt(projectId: number, groupId: number): Promise<number | undefined>;
  insertAssignment(projectId: number, groupId: number, now: number): Promise<void>;
  deleteAssignment(projectId: number, groupId: number): Promise<void>;
  /** How many people each project has: a person once, however many assigned groups they are in. By project id. */
  memberCounts(): Promise<{ project_id: number; n: number }[]>;
  /** The people of a project whose token is not revoked, by id. */
  members(projectId: number): Promise<DbMember[]>;
  memberOf(projectId: number, personId: number): Promise<boolean>;
  /** The projects a person is a member of, by id. */
  projectIdsOf(personId: number): Promise<number[]>;
  /** The maintainers of one project, or of every project: members whose token is not revoked who were appointed or are in Administrators. By project, then person id. */
  maintainers(projectId: number | null): Promise<DbMaintainer[]>;
  /** Every appointment of a project, a member or not, by person id. */
  appointments(projectId: number): Promise<DbAppointment[]>;
  appointedAt(projectId: number, personId: number): Promise<number | undefined>;
  insertAppointment(projectId: number, personId: number, now: number, byId: number | null, byName: string): Promise<void>;
  deleteAppointment(projectId: number, personId: number): Promise<void>;
  insertAsk(a: { id: string; project_id: number; person_id: number; created_at: number; made_when_no_maintainer: number }): Promise<void>;
  /** The open asks of a project, oldest first, then by person id. */
  openAskRows(projectId: number): Promise<DbAsk[]>;
  /** A person's latest ask: the one open if there is one, else the newest that ended. */
  latestAskRow(projectId: number, personId: number): Promise<DbAsk | undefined>;
  endAskRow(id: string, now: number, how: string): Promise<void>;
  /** Every ask of a project, newest first, then the higher person id first, then the one that ended last. */
  askRows(projectId: number, limit: number, offset: number): Promise<DbAsk[]>;
  countAsks(projectId: number): Promise<number>;
  /** Ends every open ask whose person is no longer a member (`withdrawn`) or is a member who is an Admin, so a maintainer with no appointment (`appointed`), at `now`. The people store runs the same statements when it ends a membership. */
  settleAsks(now: number): Promise<void>;
  groupName(groupId: number): Promise<string | undefined>;
  /** A person's name, and whether they are an Administrator with a token that is not revoked. */
  person(personId: number): Promise<{ name: string; admin: boolean; revoked: boolean } | undefined>;
  insertChange(c: Omit<DbChange, 'id'>): Promise<void>;
  /** The changes, newest first. */
  changes(limit: number, offset: number): Promise<DbChange[]>;
  changeCount(): Promise<number>;
  /** The newest `limit` access changes of one project, newest first (by time, then the later insertion first). */
  recordAccess(projectId: number, limit: number): Promise<DbChange[]>;
  /**
   * The newest `limit` touches of a project's memories in the memory log, newest first (by time, then the later insertion first): those of a project memory and the loads of a session, never a search, which is a person's
   * own act. A touch of a personal memory (a session load names none) has no memory id.
   */
  recordTouches(projectId: number, limit: number): Promise<DbTouch[]>;
  /** The newest `limit` of the project's membership changes (a person put in or taken out of a group that gives it, or created in one), newest first (by time, then the later insertion first). */
  recordMembership(projectId: number, limit: number): Promise<DbAccessNotice[]>;
  /** The newest `limit` alerts of one project, newest first (by time, then the later insertion first). */
  recordAlerts(projectId: number, limit: number): Promise<DbAccessAlert[]>;
  /** How many lines the three have in all. */
  recordCount(projectId: number): Promise<number>;
  sessionProject(sessionId: string): Promise<DbSession | undefined>;
  insertSessionProject(s: { sessionId: string; projectId: number | null; ownerId: number | null; machineId: string; root: string; origin: string | null; now: number }): Promise<void>;
  /** The folders a person's sessions started in, on one machine, with no remote and no recorded repository name, leaving out a folder where another session of the person has a project from its repository (a launch placeholder is written before the remote exists). Each once, by folder. */
  seenRoots(personId: number, machineId: string): Promise<string[]>;
  rules(personId: number, machineId: string): Promise<DbRule[]>;
  rule(personId: number, machineId: string, directory: string): Promise<DbRule | undefined>;
  upsertRule(personId: number, machineId: string, directory: string, project: string, now: number): Promise<void>;
  deleteRule(personId: number, machineId: string, directory: string): Promise<boolean>;
}

/** What a store needs besides its queries. The memory store of #1397 replaces `memoryCount`. */
export interface ProjectOptions {
  /** The memories a project holds, Recently deleted included. There is no memory store yet, so the default holds none. */
  memoryCount?: (projectId: number) => Promise<number>;
  /** The open requests about a project's memories (#1681). */
  requestCount?: (projectId: number) => Promise<number>;
  /** What a project holds by state: the memories kept, the flagged ones among them and those in Recently deleted (#1681). */
  memoryStates?: (projectId: number) => Promise<{ kept: number; flagged: number; trashed: number }>;
}

const toProject = (r: DbProject): ProjectRow => ({ id: r.id, name: r.name, createdAt: r.created_at });
const byText = (a: string, b: string): number => compareText(a.toLowerCase(), b.toLowerCase()) || compareText(a, b);
const byName = (a: { name: string; id: number }, b: { name: string; id: number }): number => compareText(a.name.toLowerCase(), b.name.toLowerCase()) || compareText(a.name, b.name) || a.id - b.id;

/** The order of the kinds of line at one moment: an access change, a membership change, a memory touch, then an alert. */
const RECORD_RANK = { access: 0, membership: 1, memory: 2, alert: 3 } as const;
const byRecord = (a: ProjectRecordRow, b: ProjectRecordRow): number => b.t - a.t || RECORD_RANK[a.source] - RECORD_RANK[b.source] || b.seq - a.seq;

function toChange(r: DbChange): ProjectChangeRow {
  return { id: r.id, t: r.t, kind: r.kind as ProjectChangeKind, projectId: r.project_id, projectName: r.project_name, groupId: r.group_id, groupName: r.group_name, personId: r.person_id, personName: r.person_name, byId: r.by_id, byName: r.by_name };
}

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new ProjectError('invalid', 'A time must be a whole number');
};

export function projectStoreOver(db: ProjectDb, opts: ProjectOptions = {}): ProjectStoreApi {
  const memoryCount = opts.memoryCount ?? (async () => 0);
  const requestCount = opts.requestCount ?? (async () => 0);
  const memoryStates = opts.memoryStates ?? (async () => ({ kept: 0, flagged: 0, trashed: 0 }));

  const need = async (id: number): Promise<DbProject> => {
    const p = await db.project(id);
    if (!p) throw new ProjectError('not-found', 'No such project');
    return p;
  };
  const record = (kind: ProjectChangeKind, p: DbProject, now: number, by: ChangeBy, who: { group?: { id: number; name: string }; person?: { id: number; name: string } }): Promise<void> =>
    db.insertChange({
      t: now, kind, project_id: p.id, project_name: p.name, group_id: who.group?.id ?? null, group_name: who.group?.name ?? null,
      person_id: who.person?.id ?? null, person_name: who.person?.name ?? null, by_id: by.id, by_name: by.name,
    });

  /** The project `name` finds, made with it as its first name when there is none. */
  const resolve = async (rawName: string, now: number): Promise<{ project: ProjectRow; created: boolean }> => {
    if (!isRepoName(rawName)) throw new ProjectError('invalid', REPO_NAME_WORDS);
    return db.tx(async () => {
      const key = repoKey(rawName);
      const owner = await db.nameOwner(key);
      if (owner !== undefined) return { project: toProject(await need(owner)), created: false };
      const id = await db.insertProject(rawName, now);
      await db.insertName(key, rawName, id, now);
      return { project: { id, name: rawName, createdAt: now }, created: true };
    });
  };

  const maintainerRows = (rows: DbMaintainer[]): ProjectMaintainerRow[] =>
    rows.map((m) => ({ id: m.person_id, name: m.name, appointed: m.appointed === 1, admin: m.admin === 1, appointedAt: m.appointed_at, appointedBy: m.by_name }));

  const listRows = async (): Promise<ProjectListRow[]> => {
    const [projects, names, assigned, members, maintainers] = await Promise.all([db.projects(), db.names(null), db.assigned(null), db.memberCounts(), db.maintainers(null)]);
    const count = <T extends { project_id: number }>(rows: T[]) => {
      const m = new Map<number, number>();
      for (const r of rows) m.set(r.project_id, (m.get(r.project_id) ?? 0) + 1);
      return m;
    };
    const nameOf = new Map<number, string[]>();
    for (const n of names) nameOf.set(n.project_id, [...(nameOf.get(n.project_id) ?? []), n.name]);
    const groups = count(assigned);
    const maint = count(maintainers);
    const namesOf = <T extends { project_id: number }>(rows: T[], pick: (r: T) => string) => {
      const m = new Map<number, string[]>();
      for (const r of rows) m.set(r.project_id, [...(m.get(r.project_id) ?? []), pick(r)]);
      for (const l of m.values()) l.sort(byText);
      return m;
    };
    const groupNames = namesOf(assigned, (r) => r.name);
    const maintainerNames = namesOf(maintainers, (r) => r.name);
    const mem = new Map(members.map((r) => [r.project_id, r.n]));
    return Promise.all(projects.map(async (p) => ({ ...toProject(p), names: nameOf.get(p.id) ?? [], groupCount: groups.get(p.id) ?? 0, groupNames: groupNames.get(p.id) ?? [], memberCount: mem.get(p.id) ?? 0, maintainerCount: maint.get(p.id) ?? 0, maintainerNames: maintainerNames.get(p.id) ?? [], memories: await memoryCount(p.id), requests: await requestCount(p.id), ...(await memoryStates(p.id)) })));
  };

  const toAsk = (r: DbAsk): MaintainAsk => ({
    id: r.id, projectId: Number(r.project_id), personId: Number(r.person_id), personName: r.person_name, createdAt: Number(r.created_at), endedAt: r.ended_at === null ? null : Number(r.ended_at),
    howEnded: r.how_ended as MaintainAsk['howEnded'], madeWhenNoMaintainer: Number(r.made_when_no_maintainer) === 1,
  });
  /** A member of the project whose token is not revoked. */
  const isMember = async (projectId: number, personId: number): Promise<boolean> => {
    const who = await db.person(personId);
    return who !== undefined && !who.revoked && (await db.memberOf(projectId, personId));
  };
  /** Ends the open asks of people who are not members any more or are Admin members, at `now`. The caller holds the transaction. */
  const settleAsks = (now: number): Promise<void> => db.settleAsks(now);

  const store: ProjectStoreApi = {
    async askToMaintain(projectId, personId, now) {
      checkTime(now);
      return db.tx(async () => {
        await need(projectId);
        if (!(await isMember(projectId, personId))) throw new ProjectError('not-found', 'No such member of the project');
        const maintainers = await db.maintainers(projectId);
        if (maintainers.some((m) => m.person_id === personId)) throw new ProjectError('already-maintainer', 'The person is a maintainer of the project already');
        if ((await db.latestAskRow(projectId, personId))?.ended_at === null) throw new ProjectError('already-asked', 'The person has asked to maintain the project already');
        await db.insertAsk({ id: randomUUID(), project_id: projectId, person_id: personId, created_at: now, made_when_no_maintainer: maintainers.length === 0 ? 1 : 0 });
        return toAsk((await db.latestAskRow(projectId, personId))!);
      });
    },

    async withdrawAsk(projectId, personId, now) {
      checkTime(now);
      return db.tx(async () => {
        await need(projectId);
        const open = (await isMember(projectId, personId)) ? await db.latestAskRow(projectId, personId) : undefined;
        if (!open || open.ended_at !== null) throw new ProjectError('not-found', 'The person has no open ask for the project');
        await db.endAskRow(open.id, now, 'withdrawn');
        return toAsk({ ...open, ended_at: now, how_ended: 'withdrawn' });
      });
    },

    async openAsks(projectId) {
      const rows = await db.openAskRows(projectId);
      const out: MaintainAsk[] = [];
      for (const r of rows) if (await isMember(projectId, r.person_id)) out.push(toAsk(r));
      return out;
    },

    async askHistory(projectId, page) {
      await need(projectId);
      const { page: n, pageSize } = pageIn(page ?? {});
      const total = await db.countAsks(projectId);
      return { total, page: n, pageSize, rows: (await db.askRows(projectId, pageSize, (n - 1) * pageSize)).map(toAsk) };
    },

    async askOf(projectId, personId) {
      const r = await db.latestAskRow(projectId, personId);
      return r && toAsk(r);
    },

    async endAsksOnAppointment(projectId, personId, now) {
      checkTime(now);
      return db.tx(async () => {
        await need(projectId);
        await settleAsks(now);
        const ended: MaintainAsk[] = [];
        for (const a of await db.openAskRows(projectId)) {
          const how = a.person_id === personId ? 'appointed' : Number(a.made_when_no_maintainer) === 1 ? 'other-appointed' : null;
          if (how === null) continue;
          await db.endAskRow(a.id, now, how);
          ended.push(toAsk({ ...a, ended_at: now, how_ended: how }));
        }
        return ended;
      });
    },

    resolveName: (rawName, now) => {
      checkTime(now);
      return resolve(rawName, now);
    },

    startSession: (s: SessionStart) =>
      db.tx(async () => {
        checkTime(s.now);
        const had = await db.sessionProject(s.sessionId);
        if (had) return had.project_id;
        // The repository's own name wins. A folder with no remote has a project only when its person named it (SPEC 13.3).
        const origin = repoNameOf(s.origin);
        let name = origin;
        if (name === null && s.ownerId !== null) name = (await db.rule(s.ownerId, s.machineId, s.root))?.project_name ?? null;
        const hit = name !== null && isRepoName(name) ? await resolve(name, s.now) : null;
        await db.insertSessionProject({ sessionId: s.sessionId, projectId: hit?.project.id ?? null, ownerId: s.ownerId, machineId: s.machineId, root: s.root, origin, now: s.now });
        return hit?.project.id ?? null;
      }),

    async projectOfSession(sessionId): Promise<SessionProject | undefined> {
      const r = await db.sessionProject(sessionId);
      return r && { projectId: r.project_id, name: r.name };
    },

    async list(o: ListIn<(typeof PROJECT_SORTS)[number]>): Promise<Paged<ProjectListRow>> {
      const rows = (await listRows()).filter((p) => found(o.q, [p.name, ...p.names]));
      return pagedOf(rows, o, { name: (r) => r.name.toLowerCase(), groups: (r) => r.groupCount, members: (r) => r.memberCount, maintainers: (r) => r.maintainerCount, memories: (r) => r.kept, requests: (r) => r.requests }, 'name', byName);
    },

    async pick(o: { q?: string; limit?: number; exclude?: number }): Promise<Picks<ProjectPick>> {
      const limit = Number.isSafeInteger(o.limit) && o.limit! >= 1 ? Math.min(o.limit!, 50) : 8;
      const [projects, names] = await Promise.all([db.projects(), db.names(null)]);
      const q = searchOf(o.q).toLowerCase();
      const nameOf = new Map<number, string[]>();
      for (const n of names) nameOf.set(n.project_id, [...(nameOf.get(n.project_id) ?? []), n.name]);
      const hits = projects.filter((p) => p.id !== o.exclude && found(q, [p.name, ...(nameOf.get(p.id) ?? [])])).map((p) => ({ id: p.id, name: p.name }));
      // Those whose name starts with the search first, then by name.
      const starts = (p: ProjectPick) => (q !== '' && p.name.toLowerCase().startsWith(q) ? 0 : 1);
      hits.sort((a, b) => starts(a) - starts(b) || byName(a, b));
      return { total: hits.length, rows: hits.slice(0, limit) };
    },

    async get(id): Promise<ProjectDetail | undefined> {
      const p = await db.project(id);
      if (!p) return undefined;
      const [names, assigned, members, maintainers, memories, requests, states] = await Promise.all([db.names(id), db.assigned(id), db.memberCounts(), db.maintainers(id), memoryCount(id), requestCount(id), memoryStates(id)]);
      return {
        ...toProject(p), names: names.map((n) => n.name), repoNames: names.map((n) => ({ name: n.name, addedAt: n.added_at })),
        groupCount: assigned.length, groupNames: assigned.map((g) => g.name).sort(byText), memberCount: members.find((m) => m.project_id === id)?.n ?? 0,
        maintainerCount: maintainers.length, maintainerNames: maintainers.map((m) => m.name).sort(byText), memories, requests, ...states,
      };
    },

    async create(rawName, now) {
      checkTime(now);
      const name = rawName.trim();
      if (!isTypedName(name)) throw new ProjectError('invalid', TYPED_NAME_WORDS);
      return db.tx(async () => {
        const owner = await db.nameOwner(repoKey(name));
        if (owner !== undefined) {
          const o = await need(owner);
          throw new ProjectError('name-taken', `The name ${name} belongs to the project ${o.name}`, { id: o.id, name: o.name });
        }
        const id = await db.insertProject(name, now);
        await db.insertName(repoKey(name), name, id, now);
        return { id, name, createdAt: now };
      });
    },

    async rename(id, rawName) {
      const name = rawName.trim();
      if (!isTypedName(name)) throw new ProjectError('invalid', TYPED_NAME_WORDS);
      return db.tx(async () => {
        const p = await need(id);
        await db.renameProject(id, name);
        return { ...toProject(p), name };
      });
    },

    memoryCount: (id) => memoryCount(id),

    async delete(id, now, by = SERVER_CHANGE) {
      checkTime(now);
      return db.tx(async () => {
        const p = await need(id);
        const held = await memoryCount(id);
        if (held > 0) throw new ProjectError('holds-memories', holdsMemoriesWords(held));
        // Every way into the project goes with it, and each is recorded, so those who held it can be told (SPEC 13.3).
        for (const g of await db.assigned(id)) await record('group-removed', p, now, by, { group: { id: g.id, name: g.name } });
        for (const a of await db.appointments(id)) await record('maintainer-removed', p, now, by, { person: { id: a.person_id, name: a.name ?? '' } });
        await db.deleteProject(id);
        return toProject(p);
      });
    },

    async addName(id, rawName, now) {
      checkTime(now);
      const name = rawName.trim();
      if (!isRepoName(name)) throw new ProjectError('invalid', REPO_NAME_WORDS);
      return db.tx(async () => {
        await need(id);
        const owner = await db.nameOwner(repoKey(name));
        if (owner === id) return false;
        if (owner !== undefined) {
          const o = await need(owner);
          throw new ProjectError('name-taken', `The name ${name} belongs to the project ${o.name}`, { id: o.id, name: o.name });
        }
        await db.insertName(repoKey(name), name, id, now);
        return true;
      });
    },

    async removeName(id, rawName) {
      return db.tx(async () => {
        await need(id);
        const key = repoKey(rawName.trim());
        if ((await db.nameOwner(key)) !== id) return false;
        if ((await db.names(id)).length === 1) throw new ProjectError('last-name', LAST_NAME_WORDS);
        await db.deleteName(key);
        return true;
      });
    },

    async moveName(rawName, toId) {
      return db.tx(async () => {
        const to = await need(toId);
        const key = repoKey(rawName.trim());
        const from = await db.nameOwner(key);
        if (from === undefined) throw new ProjectError('not-found', 'No project has that name');
        if (from === toId) return { moved: false, from: toProject(to), to: toProject(to) };
        if ((await db.names(from)).length === 1) throw new ProjectError('last-name', LAST_NAME_WORDS);
        await db.moveName(key, toId);
        return { moved: true, from: toProject(await need(from)), to: toProject(to) };
      });
    },

    async groupsOf(id, o: ListIn<(typeof PROJECT_GROUP_SORTS)[number]>): Promise<Paged<ProjectGroupRow>> {
      await need(id);
      const rows = (await db.assigned(id)).filter((g) => found(o.q, [g.name])).map((g) => ({ id: g.id, name: g.name, people: g.people, assignedAt: g.assigned_at }));
      return pagedOf(rows, o, { name: (r) => r.name.toLowerCase(), people: (r) => r.people }, 'name', byName);
    },

    async assignedGroupIds(id) {
      await need(id);
      return (await db.assigned(id)).map((g) => g.id).sort((a, b) => a - b);
    },

    async assignGroup(id, groupId, now, by = SERVER_CHANGE) {
      checkTime(now);
      return db.tx(async () => {
        const p = await need(id);
        const groupName = await db.groupName(groupId);
        if (groupName === undefined) throw new ProjectError('not-found', 'No such group');
        if ((await db.assignedAt(id, groupId)) !== undefined) return { projectName: p.name, groupName, changed: false };
        await db.insertAssignment(id, groupId, now);
        await record('group-assigned', p, now, by, { group: { id: groupId, name: groupName } });
        return { projectName: p.name, groupName, changed: true };
      });
    },

    async unassignGroup(id, groupId, now, by = SERVER_CHANGE) {
      checkTime(now);
      return db.tx(async () => {
        const p = await need(id);
        const groupName = await db.groupName(groupId);
        if (groupName === undefined) throw new ProjectError('not-found', 'No such group');
        if ((await db.assignedAt(id, groupId)) === undefined) return { projectName: p.name, groupName, changed: false };
        await db.deleteAssignment(id, groupId);
        await record('group-removed', p, now, by, { group: { id: groupId, name: groupName } });
        // The people who were members only through the group are not any more: their asks end.
        await settleAsks(now);
        return { projectName: p.name, groupName, changed: true };
      });
    },

    async unassignGroupEverywhere(groupId, now, by = SERVER_CHANGE) {
      checkTime(now);
      return db.tx(async () => {
        const name = await db.groupName(groupId);
        if (name === undefined) return 0;
        const projects = (await db.assigned(null)).filter((a) => a.id === groupId);
        for (const a of projects) {
          const p = await need(a.project_id);
          await db.deleteAssignment(a.project_id, groupId);
          await record('group-removed', p, now, by, { group: { id: groupId, name } });
          await settleAsks(now);
        }
        return projects.length;
      });
    },

    async maintainersOf(id, o: ListIn<(typeof MAINTAINER_SORTS)[number]>): Promise<Paged<ProjectMaintainerRow>> {
      await need(id);
      const rows = maintainerRows(await db.maintainers(id)).filter((m) => found(o.q, [m.name]));
      return pagedOf(rows, o, { name: (r) => r.name.toLowerCase(), since: (r) => r.appointedAt ?? Number.MAX_SAFE_INTEGER }, 'name', byName);
    },

    async pickMaintainers(id, o: { q?: string; limit?: number }): Promise<Picks<ProjectPick>> {
      await need(id);
      const limit = Number.isSafeInteger(o.limit) && o.limit! >= 1 ? Math.min(o.limit!, 50) : 8;
      const already = new Set((await db.maintainers(id)).map((m) => m.person_id));
      const q = searchOf(o.q).toLowerCase();
      const hits = (await db.members(id)).filter((m) => !already.has(m.id) && found(q, [m.name]));
      const starts = (p: ProjectPick) => (q !== '' && p.name.toLowerCase().startsWith(q) ? 0 : 1);
      hits.sort((a, b) => starts(a) - starts(b) || byName(a, b));
      return { total: hits.length, rows: hits.slice(0, limit) };
    },

    async appoint(id, personId, now, by = SERVER_CHANGE) {
      checkTime(now);
      return db.tx(async () => {
        const p = await need(id);
        const who = await db.person(personId);
        if (!who) throw new ProjectError('not-found', 'No such person');
        if (who.revoked || !(await db.memberOf(id, personId))) throw new ProjectError('not-a-member', `${who.name} is not a member of ${p.name}. Assign a group they are in first.`);
        // An Administrator who is a member is a maintainer already: nothing to appoint.
        if (who.admin || (await db.appointedAt(id, personId)) !== undefined) return { projectName: p.name, personName: who.name, changed: false, endedAsks: [] };
        await db.insertAppointment(id, personId, now, by.id, by.name);
        await record('maintainer-appointed', p, now, by, { person: { id: personId, name: who.name } });
        const endedAsks = await store.endAsksOnAppointment(id, personId, now);
        return { projectName: p.name, personName: who.name, changed: true, endedAsks };
      });
    },

    async unappoint(id, personId, now, by = SERVER_CHANGE) {
      checkTime(now);
      return db.tx(async () => {
        const p = await need(id);
        const who = await db.person(personId);
        if (!who) throw new ProjectError('not-found', 'No such person');
        if (who.admin && !who.revoked && (await db.memberOf(id, personId))) throw new ProjectError('admin-maintainer', `${who.name} is an Admin and a member of ${p.name}, so they are always a maintainer.`);
        if ((await db.appointedAt(id, personId)) === undefined) return { projectName: p.name, personName: who.name, changed: false };
        await db.deleteAppointment(id, personId);
        await record('maintainer-removed', p, now, by, { person: { id: personId, name: who.name } });
        return { projectName: p.name, personName: who.name, changed: true };
      });
    },

    async projectsOf(personId): Promise<MemberProject[]> {
      const ids = await db.projectIdsOf(personId);
      if (ids.length === 0) return [];
      const [projects, names, maint] = await Promise.all([db.projects(), db.names(null), db.maintainers(null)]);
      const mine = new Set(ids);
      const maintains = new Set(maint.filter((m) => m.person_id === personId).map((m) => m.project_id));
      return projects.filter((p) => mine.has(p.id)).map((p) => ({ id: p.id, name: p.name, names: names.filter((n) => n.project_id === p.id).map((n) => n.name), maintainer: maintains.has(p.id) })).sort(byName);
    },

    memberOf: (id, personId) => db.memberOf(id, personId),

    async maintainerOf(id, personId) {
      return (await db.maintainers(id)).some((m) => m.person_id === personId);
    },

    async changes(o: Partial<PageIn>): Promise<Paged<ProjectChangeRow>> {
      const { page, pageSize } = pageIn(o);
      const total = await db.changeCount();
      const rows = (await db.changes(pageSize, (page - 1) * pageSize)).map(toChange);
      return { total, page, pageSize, rows };
    },

    async record(id, o: Partial<PageIn> = {}): Promise<Paged<ProjectRecordRow>> {
      await need(id);
      const { page, pageSize } = pageIn(o);
      // Each kind is read newest first as far as this page reaches and the three are merged in one order, so every adapter answers the same page.
      const reach = page * pageSize;
      const [total, access, membership, touches, alerts] = await Promise.all([db.recordCount(id), db.recordAccess(id, reach), db.recordMembership(id, reach), db.recordTouches(id, reach), db.recordAlerts(id, reach)]);
      const lines: ProjectRecordRow[] = [
        ...access.map((r): ProjectRecordRow => ({ source: 'access', seq: Number(r.id), t: Number(r.t), kind: r.kind as ProjectChangeKind, groupId: r.group_id == null ? null : Number(r.group_id), groupName: r.group_name, personId: r.person_id == null ? null : Number(r.person_id), personName: r.person_name, byId: r.by_id == null ? null : Number(r.by_id), byName: r.by_name })),
        ...membership.map((r): ProjectRecordRow => ({ source: 'membership', seq: Number(r.seq), t: Number(r.t), action: r.action as MembershipAction, groupId: r.group_id == null ? null : Number(r.group_id), groupName: r.group_name, personId: r.person_id == null ? null : Number(r.person_id), personName: r.person_name, byId: r.by_id == null ? null : Number(r.by_id), byName: r.by_name })),
        ...touches.map((r): ProjectRecordRow => ({ source: 'memory', seq: Number(r.seq), t: Number(r.t), act: r.act, memoryId: r.memory_id, personId: r.person_id == null ? null : Number(r.person_id), personName: r.person_name, agentName: r.agent_name, memoryName: r.memory_name, requestId: r.request_id, ...touchDetail(r.detail_json) })),
        ...alerts.map((r): ProjectRecordRow => {
          const a = toAccessAlert(r);
          return { source: 'alert', seq: a.id, t: a.t, via: a.via, groupId: a.groupId, groupName: a.groupName, personId: a.personId, personName: a.personName, byId: a.byId, byName: a.byName, gainedAt: a.gainedAt, reads: a.reads, memories: a.memories };
        }),
      ].sort(byRecord);
      return { total, page, pageSize, rows: lines.slice(reach - pageSize, reach) };
    },

    async directoryRules(personId, machineId, o: ListIn<(typeof RULE_SORTS)[number]>): Promise<Paged<DirectoryRuleRow>> {
      const rows = (await db.rules(personId, machineId)).map((r) => ({ directory: r.directory, project: r.project_name, createdAt: r.created_at }));
      const by = (a: DirectoryRuleRow, b: DirectoryRuleRow) => compareText(a.directory, b.directory);
      return pagedOf(rows, o, { directory: (r) => r.directory, project: (r) => r.project.toLowerCase() }, 'directory', by);
    },

    async unruledDirectories(personId, machineId) {
      const ruled = new Set((await db.rules(personId, machineId)).map((r) => r.directory));
      const seen = (await db.seenRoots(personId, machineId)).filter((d) => d.length <= DIRECTORY_MAX && !ruled.has(d));
      return { total: seen.length, rows: seen.sort(compareText).slice(0, DIRECTORIES_OFFERED) };
    },

    async setDirectoryRule(personId, machineId, directory, rawName, now) {
      checkTime(now);
      const name = rawName.trim();
      if (!isTypedName(name)) throw new ProjectError('invalid', TYPED_NAME_WORDS);
      if (directory.length > DIRECTORY_MAX) throw new ProjectError('invalid', `A directory can be at most ${DIRECTORY_MAX} characters long.`);
      return db.tx(async () => {
        const seen = (await db.seenRoots(personId, machineId)).includes(directory);
        const had = await db.rule(personId, machineId, directory);
        if (!seen && !had) throw new ProjectError('invalid', 'That directory has not been seen on this machine without a git remote.');
        if (!had && (await db.rules(personId, machineId)).length >= DIRECTORY_RULES_MAX) throw new ProjectError('over-limit', `At most ${DIRECTORY_RULES_MAX} directories can have a project on one machine.`);
        await db.upsertRule(personId, machineId, directory, name, now);
        return { directory, project: name, createdAt: had?.created_at ?? now };
      });
    },

    removeDirectoryRule: (personId, machineId, directory) => db.deleteRule(personId, machineId, directory),
  };
  return store;
}
