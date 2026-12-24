// The console's routes for the projects of the brain (#1396, SPEC 13.11): a person's own projects, the shown name a member may change, and the directory rules of their own reporters.
// They are the signed-in person's own data. There is no Admin read here: an Admin who wants a person's projects uses Admin > Memory projects, which holds names and counts and no content.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import { projectRefusal } from '../admin/adminProjects.js';
import { RULE_SORTS } from '../storage/projectRows.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import { REFUSED_WORDS, reporterRefused } from './refusedReporters.js';

export function mountProjectBrowserRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet, logger } = d;
  const projects = fleet.storage.projects;
  const now = fleet.now;

  /** The signed-in person; the admin secret has no projects of its own. Otherwise answers and returns null. */
  const viewer = async (req: Request, res: Response): Promise<{ id: number; actor: string } | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your projects' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: 'the admin secret has no projects of its own: sign in with your own name and token' });
      return null;
    }
    return { id: v.personId, actor: v.actor };
  };

  const failed = (res: Response, err: unknown): void => {
    if (projectRefusal(res, err)) return;
    logger.error('request.failed', `podium: projects request failed: ${(err as Error).message}`, { route: '/api/fleet/respond/brain/projects', reason: (err as Error).message, status: 500 });
    res.status(500).json({ ok: false, error: 'failed' });
  };

  browser.get('/brain/projects', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (me) res.json({ projects: await projects.projectsOf(me.id) });
  }));

  /** A member renames what is shown. Only the name: the repository names, the groups and the maintainers are the Admin's. */
  browser.put('/brain/projects/:id', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const id = /^\d{1,12}$/.test(String(req.params.id)) ? Number(req.params.id) : null;
    if (id === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    try {
      if (!(await projects.memberOf(id, me.id))) return void res.status(403).json({ ok: false, error: 'you are not a member of this project' });
      const before = (await projects.get(id))?.name;
      const p = await projects.rename(id, typeof req.body?.name === 'string' ? req.body.name : '');
      logger.info('project.renamed', `podium: ${me.actor} renamed the project ${before} to ${p.name}`, { project_id: id });
      res.json({ ok: true, ...p });
    } catch (err) {
      failed(res, err);
    }
  }));

  /** The viewer's own reporter and the machine it reports for; otherwise answers and returns null. */
  const reporter = async (req: Request, res: Response, me: { id: number }): Promise<string | null> => {
    const key = String(req.params.reporterKey ?? '');
    const row = key.length >= 1 && key.length <= 150 ? await d.reporters?.get(key, now(), { page: 1, pageSize: 1 }) : undefined;
    if (!row || row.whoId !== me.id) {
      res.status(404).json({ ok: false, error: 'no reporter of yours has that key' });
      return null;
    }
    return row.machineId ?? '';
  };

  /** A reporter the server refuses is read-only (#1693): answers the refusal and says so. */
  const refusedNow = async (req: Request, res: Response, personId: number): Promise<boolean> => {
    if (!(await reporterRefused(d, personId, String(req.params.reporterKey), now()))) return false;
    res.status(403).json({ ok: false, error: REFUSED_WORDS, code: 'reporter-refused' });
    return true;
  };

  /** The directory rules of one of the person's reporters, and the directories that still need one. */
  browser.get('/brain/projects/access/:reporterKey', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    const machine = me && await reporter(req, res, me);
    if (!me || machine === null || machine === undefined) return;
    const sort = typeof req.query.sort === 'string' ? req.query.sort : undefined;
    if (sort !== undefined && !(RULE_SORTS as readonly string[]).includes(sort)) return void res.status(400).json({ ok: false, error: `sort must be one of: ${RULE_SORTS.join(', ')}` });
    const dir = req.query.dir === 'desc' ? 'desc' : req.query.dir === 'asc' ? 'asc' : undefined;
    const rules = await projects.directoryRules(me.id, machine, { sort: sort as (typeof RULE_SORTS)[number] | undefined, dir, page: Number(req.query.page), pageSize: Number(req.query.pageSize) });
    res.json({ rules, unruled: await projects.unruledDirectories(me.id, machine) });
  }));

  browser.put('/brain/projects/access/:reporterKey', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    const machine = me && await reporter(req, res, me);
    if (!me || machine === null || machine === undefined || (await refusedNow(req, res, me.id))) return;
    try {
      const rule = await projects.setDirectoryRule(me.id, machine, typeof req.body?.directory === 'string' ? req.body.directory : '', typeof req.body?.name === 'string' ? req.body.name : '', now());
      res.json({ ok: true, ...rule });
    } catch (err) {
      failed(res, err);
    }
  }));

  browser.delete('/brain/projects/access/:reporterKey', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    const machine = me && await reporter(req, res, me);
    if (!me || machine === null || machine === undefined || (await refusedNow(req, res, me.id))) return;
    res.json({ ok: true, removed: await projects.removeDirectoryRule(me.id, machine, typeof req.query.directory === 'string' ? req.query.directory : '') });
  }));
}
