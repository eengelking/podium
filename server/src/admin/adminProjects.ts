// The Admin's routes for the projects of the brain (#1396): name, rename and delete a project, map repository names to it, assign groups, appoint maintainers.
// They sit behind the unlocked Admin session like the rest of Admin. Every change is an Admin Log entry, and a change of access is also recorded durably by the store for #1433.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from '../fleet/asyncHandler.js';
import { ProjectError, PROJECT_SORTS, PROJECT_GROUP_SORTS, MAINTAINER_SORTS, PROJECT_CHANGE_KINDS } from '../storage/projectRows.js';
import type { ListIn } from '../storage/rows.js';
import type { MaintainAsk } from '../storage/projectRows.js';
import type { AccessAlertApi, PeopleStoreApi, ProjectStoreApi } from '../storage/types.js';
import type { Fields } from '../logging/logger.js';
import type { AccessWatch } from './accessWatch.js';
import { ACCESS_ALERT_SHOWN_MS } from '../storage/accessAlertRows.js';
import { alertWords } from '../fleet/accessNotices.js';

const PROJECT_STATUS: Record<ProjectError['code'], number> = {
  invalid: 400, 'over-limit': 422, 'not-found': 404, 'name-taken': 409, 'last-name': 409, 'holds-memories': 409, 'not-a-member': 403, 'admin-maintainer': 409, 'already-asked': 409, 'already-maintainer': 409,
};

/** Answers a refusal of the project store with its status and words; false for any other error, which the caller answers. */
export function projectRefusal(res: Response, err: unknown): boolean {
  if (!(err instanceof ProjectError)) return false;
  res.status(PROJECT_STATUS[err.code]).json({ ok: false, error: err.message, code: err.code, ...(err.owner ? { owner: err.owner } : {}) });
  return true;
}

export interface ProjectRoutesDeps {
  router: Router;
  projects: ProjectStoreApi;
  people: PeopleStoreApi;
  now: () => number;
  audit: (req: Request, kind: string, detail: string, fields?: Fields) => Promise<void>;
  adminRef: (req: Request) => Promise<{ name: string; id: number | null }>;
  listQuery: <S extends string>(req: Request, res: Response, sorts: readonly S[]) => (ListIn<S> & { page: number; pageSize: number }) | null;
  idParam: (v: string) => number | null;
  fail: (res: Response, err: unknown) => void;
  /** Tells open consoles that who is a member or a maintainer of a project changed, so My reporters reads its switches again (#1395). Carries nothing. */
  onBrainAccessChanged?: () => void;
  /** Tells open consoles that a notice of an access change was written (#1433), so they read their notices again. */
  onAccessNoticesChanged?: () => void;
  /** Tells who asked to maintain a project that an appointment ended their ask (#1404): the project, the asks as they ended, and the name of the person appointed. */
  onAsksEnded?: (projectId: number, asks: MaintainAsk[], appointed: string) => void | Promise<void>;
  /** The join, read and leave alert's watch (#1433). Without it no window is opened or closed. */
  watch?: AccessWatch;
  /** The join, read and leave alerts' record (#1433), which an Admin reads in Memory record. Without it the route is not mounted. */
  accessAlerts?: AccessAlertApi;
}

export function mountProjectRoutes(d: ProjectRoutesDeps): void {
  const { router, projects, people, now, audit, adminRef, listQuery, idParam, onBrainAccessChanged, onAccessNoticesChanged, onAsksEnded, watch, accessAlerts } = d;
  /** The projects the signed-in Admin is a member of: none when the Admin session is not a person's. */
  const memberIds = async (req: Request): Promise<Set<number>> => {
    const me = (await adminRef(req)).id;
    return new Set(me === null ? [] : (await projects.projectsOf(me)).map((p) => p.id));
  };
  const fail = (res: Response, err: unknown) => (projectRefusal(res, err) ? undefined : d.fail(res, err));
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const one = (v: unknown): string => (typeof v === 'string' ? v : '');

  /** The project a request is about, or a 400 or 404 already sent. */
  async function target(req: Request, res: Response): Promise<number | null> {
    const id = idParam(one(req.params.id));
    if (id === null) {
      res.status(400).json({ ok: false, error: 'bad id' });
      return null;
    }
    if (!(await projects.get(id))) {
      res.status(404).json({ ok: false, error: 'unknown project', code: 'not-found' });
      return null;
    }
    return id;
  }

  router.get('/brain/projects', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, PROJECT_SORTS);
    if (!query) return;
    const page = await projects.list(query);
    const mine = await memberIds(req);
    res.json({ ...page, rows: page.rows.map((r) => ({ ...r, viewerMember: mine.has(r.id) })) });
  }));

  // The record line of every join, read and leave alert, newest first, of one project (`?project=<id>`) or of all (#1433, SPEC 13.13). The alert shows for 30 days (`active`) and its line stays for good. It holds names,
  // counts and times, never a memory or its text: what an Admin reads here is what the alert already told the Admins.
  if (accessAlerts) {
    router.get('/brain/access-alerts', asyncHandler(async (req, res) => {
      const raw = req.query.project;
      const project = raw === undefined ? null : idParam(text(raw));
      if (project === null && raw !== undefined) return void res.status(400).json({ ok: false, error: 'project must be a project id' });
      const got = await accessAlerts.list(project, { page: Number(req.query.page), pageSize: Number(req.query.pageSize) });
      const at = now();
      res.json({ ...got, serverTime: at, rows: got.rows.map((a) => ({ ...a, ...alertWords(a), active: at - a.t < ACCESS_ALERT_SHOWN_MS })) });
    }));
  }

  router.get('/brain/projects/pick', asyncHandler(async (req, res) => {
    const exclude = req.query.exclude === undefined ? undefined : idParam(text(req.query.exclude));
    if (exclude === null) return void res.status(400).json({ ok: false, error: 'exclude must be a project id' });
    res.json(await projects.pick({ q: text(req.query.q), limit: Number(req.query.limit), exclude }));
  }));

  router.get('/brain/projects/changes', asyncHandler(async (req, res) => {
    res.json({ kinds: PROJECT_CHANGE_KINDS, ...(await projects.changes({ page: Number(req.query.page), pageSize: Number(req.query.pageSize) })) });
  }));

  router.get('/brain/projects/:id', asyncHandler(async (req, res) => {
    const id = await target(req, res);
    if (id !== null) res.json({ ...(await projects.get(id)), viewerMember: (await memberIds(req)).has(id) });
  }));

  router.post('/brain/projects', asyncHandler(async (req, res) => {
    try {
      const p = await projects.create(text(req.body?.name), now());
      await audit(req, 'project_created', `Created the project ${p.name}`, { project_id: p.id });
      res.status(201).json({ ok: true, ...p });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.put('/brain/projects/:id', asyncHandler(async (req, res) => {
    const id = await target(req, res);
    if (id === null) return;
    try {
      const before = (await projects.get(id))!.name;
      const p = await projects.rename(id, text(req.body?.name));
      await audit(req, 'project_renamed', `Renamed the project ${before} to ${p.name}`, { project_id: id });
      res.json({ ok: true, ...p });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.delete('/brain/projects/:id', asyncHandler(async (req, res) => {
    const id = await target(req, res);
    if (id === null) return;
    try {
      const p = await projects.delete(id, now(), await adminRef(req));
      onBrainAccessChanged?.();
      await audit(req, 'project_deleted', `Deleted the project ${p.name}`, { project_id: id });
      res.json({ ok: true });
    } catch (err) {
      fail(res, err);
    }
  }));

  // ---- repository names -----------------------------------------------------------------------

  router.put('/brain/projects/:id/names', asyncHandler(async (req, res) => {
    const id = await target(req, res);
    if (id === null) return;
    const name = text(req.body?.name);
    try {
      if (req.body?.move === true) {
        const m = await projects.moveName(name, id);
        if (m.moved) await audit(req, 'project_name_moved', `Moved the repository name ${name} from the project ${m.from.name} to ${m.to.name}`, { project_id: id, from_project_id: m.from.id });
        return void res.json({ ok: true, moved: m.moved, from: m.from, to: m.to });
      }
      const added = await projects.addName(id, name, now());
      if (added) await audit(req, 'project_name_added', `Added the repository name ${name} to the project ${(await projects.get(id))!.name}`, { project_id: id });
      res.json({ ok: true, added });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.delete('/brain/projects/:id/names/:name', asyncHandler(async (req, res) => {
    const id = await target(req, res);
    if (id === null) return;
    try {
      const name = one(req.params.name);
      const removed = await projects.removeName(id, name);
      if (removed) await audit(req, 'project_name_removed', `Removed the repository name ${name} from the project ${(await projects.get(id))!.name}`, { project_id: id });
      res.json({ ok: true, removed });
    } catch (err) {
      fail(res, err);
    }
  }));

  // ---- groups ---------------------------------------------------------------------------------

  // The groups to pick from, each marked `has` when this project already has it, from every group the project has and not from the page of its list (#1396).
  router.get('/brain/projects/:id/groups/pick', asyncHandler(async (req, res) => {
    const id = await target(req, res);
    if (id === null || id === undefined) return;
    const have = await projects.assignedGroupIds(id);
    const picks = await people.pickGroups({ q: text(req.query.q), have, limit: Number(req.query.limit) });
    const held = new Set(have);
    res.json({ ...picks, rows: picks.rows.map((g) => ({ ...g, has: held.has(g.id) })) });
  }));

  router.get('/brain/projects/:id/groups', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, PROJECT_GROUP_SORTS);
    const id = query && await target(req, res);
    if (!query || id === null || id === undefined) return;
    const page = await projects.groupsOf(id, query);
    // Up to four names of the people in each group, for the line under it (names are on Admin > Groups already).
    const rows = await Promise.all(page.rows.map(async (g) => ({ ...g, peopleNames: (await people.membersOfGroup(g.id, { pageSize: 5 })).rows.filter((m) => m.revokedAt === null).slice(0, 4).map((m) => m.name) })));
    res.json({ ...page, rows });
  }));

  const assignment = (assign: boolean) => asyncHandler(async (req, res) => {
    const id = await target(req, res);
    const groupId = idParam(one(req.params.groupId));
    if (id === null) return;
    if (groupId === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    try {
      const by = await adminRef(req);
      // The Admins in the group reach the project once it is assigned and do not once it is taken off (#1433).
      const reached = watch ? await watch.reach(await watch.adminsOf(groupId)) : undefined;
      const r = assign ? await projects.assignGroup(id, groupId, now(), by) : await projects.unassignGroup(id, groupId, now(), by);
      if (r.changed) onBrainAccessChanged?.();
      if (r.changed) onAccessNoticesChanged?.();
      if (r.changed) await audit(req, assign ? 'project_group_assigned' : 'project_group_removed', assign ? `Assigned the project ${r.projectName} to the group ${r.groupName}` : `Took the project ${r.projectName} off the group ${r.groupName}`, { project_id: id, group_id: groupId });
      // The change is on record before the alert's own write, which must not lose its line (#1433).
      if (r.changed && reached) await watch?.settle(reached, { by, via: 'assign', group: { id: groupId, name: r.groupName } });
      res.json({ ok: true, changed: r.changed });
    } catch (err) {
      fail(res, err);
    }
  });
  router.put('/brain/projects/:id/groups/:groupId', assignment(true));
  router.delete('/brain/projects/:id/groups/:groupId', assignment(false));

  // ---- maintainers ----------------------------------------------------------------------------

  router.get('/brain/projects/:id/maintainers', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, MAINTAINER_SORTS);
    const id = query && await target(req, res);
    if (!query || id === null || id === undefined) return;
    const page = await projects.maintainersOf(id, query);
    const assigned = new Set((await projects.get(id))?.groupNames ?? []);
    // The assigned groups each maintainer is in, which is why they are members.
    const rows = await Promise.all(page.rows.map(async (m) => ({ ...m, inGroups: (await people.groupsOfPerson(m.id, { sort: 'name', pageSize: 100 })).rows.map((g) => g.name).filter((n) => assigned.has(n)) })));
    res.json({ ...page, rows, viewerId: (await adminRef(req)).id });
  }));

  router.get('/brain/projects/:id/maintainers/pick', asyncHandler(async (req, res) => {
    const id = await target(req, res);
    if (id !== null) res.json(await projects.pickMaintainers(id, { q: text(req.query.q), limit: Number(req.query.limit) }));
  }));

  const appointment = (appoint: boolean) => asyncHandler(async (req, res) => {
    const id = await target(req, res);
    const personId = idParam(one(req.params.personId));
    if (id === null) return;
    if (personId === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    try {
      const by = await adminRef(req);
      // The asks open now, so that those the appointment ended are told afterwards (#1404): the store ends them in the appointment's own transaction.
      const asking = appoint && onAsksEnded ? await projects.openAsks(id) : [];
      const r = appoint ? await projects.appoint(id, personId, now(), by) : await projects.unappoint(id, personId, now(), by);
      if (r.changed) onBrainAccessChanged?.();
      if (r.changed) onAccessNoticesChanged?.();
      if (r.changed && asking.length > 0) {
        const ended = (await Promise.all(asking.map((a) => projects.askOf(id, a.personId)))).filter((a): a is MaintainAsk => a !== undefined && a.endedAt !== null);
        if (ended.length > 0) await onAsksEnded?.(id, ended, r.personName);
      }
      if (r.changed) await audit(req, appoint ? 'project_maintainer_appointed' : 'project_maintainer_removed', appoint ? `Appointed ${r.personName} a maintainer of the project ${r.projectName}` : `Ended ${r.personName}'s appointment as a maintainer of the project ${r.projectName}`, { project_id: id, person_id: personId });
      res.json({ ok: true, changed: r.changed });
    } catch (err) {
      fail(res, err);
    }
  });
  router.put('/brain/projects/:id/maintainers/:personId', appointment(true));
  router.delete('/brain/projects/:id/maintainers/:personId', appointment(false));
}
