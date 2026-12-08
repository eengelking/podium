// The brain's switches over HTTP (#1395, SPEC 13.1 and 13.11). The reporter's call, on the reporter port with the person's certificate, answers what a session may do with the brain now, or why it may not, with the
// `code` of 13.11 (`brain-off` or `no-person`). The person's own routes, on responding's browser router, read and set the mode of each of their reporters and the permission for an agent to act as maintainer.
// They are the signed-in person's own data: there is no Admin read of them, so nothing here needs the notice an Admin read of a person's content carries.
import type { Request, Response, Router } from 'express';
import { BRAIN_MODES, brainModeOf, type BrainMode } from '../../../plugin/core/protocol.js';
import { asyncHandler } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { refuser } from './routeGate.js';
import { NO_PERSON_WORDS, type BrainRefusal } from '../brain/switches.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import { BrainError, type BrainReader, type BrainType } from '../storage/brainRows.js';
import { IndexingError } from '../brain/brainSearch.js';

const BRAIN_TYPE_NAMES = ['user', 'feedback', 'project', 'reference'] as const;

/** The shared words of a refusal that is not one of the brain's own codes. */
const NOT_FOUND = { ok: false, error: 'No such session.', code: 'not-found' } as const;

const NO_PERSON: BrainRefusal = { ok: false, status: 403, code: 'no-person', error: NO_PERSON_WORDS };

/** The reporter's call: what this session may do with the brain, now. Every later route of the brain goes through the same `decide`. */
export function mountBrainRoutes(router: Router, d: PeerDeps): void {
  const { fleet, logger } = d;
  const refuse = refuser(logger, 'brain.refused', { session: true });

  router.get('/sessions/:id/brain/status', d.requireCertificate, asyncHandler(async (req, res) => {
    const row = await fleet.db.getSession(req.params.id!);
    const id = d.identityOf(res);
    const no = (out: BrainRefusal): void => refuse(req, res, out.status, out.error, { code: out.code });
    // A credential that is not a person's (no sign-in on the server) has no person behind it, whatever session it names.
    if (id.kind !== 'person') {
      return void no(NO_PERSON);
    }
    // A session that is not there or has ended is not found. One that belongs to no one has no person behind it. Another person's is not found either, so no one learns that it exists.
    if (!row || !fleet.isLive(row.id)) return void res.status(404).json(NOT_FOUND);
    if (row.owner_id !== null && row.owner_id !== id.person.id) return void res.status(404).json(NOT_FOUND);
    const out = await fleet.brain.decide(row.id, row.owner_id);
    if (!out.ok) return void no(out);
    res.json({ ok: true, mode: out.mode });
  }));

  /**
   * The gate of the brain's own calls (#1399): a person's certificate, a live session of theirs, and the brain on for it (`decide`). Answers and returns null otherwise. On success it
   * gives the reader the access rules of SPEC 13.3 apply to: the session's project (none when it has none) and the projects its person is a member of.
   */
  const reader = async (req: Request, res: Response): Promise<BrainReader | null> => {
    const row = await fleet.db.getSession(String(req.params.id));
    const id = d.identityOf(res);
    const no = (out: BrainRefusal): null => {
      refuse(req, res, out.status, out.error, { code: out.code });
      return null;
    };
    if (id.kind !== 'person') return no(NO_PERSON);
    if (!row || !fleet.isLive(row.id) || (row.owner_id !== null && row.owner_id !== id.person.id)) {
      res.status(404).json(NOT_FOUND);
      return null;
    }
    const out = await fleet.brain.decide(row.id, row.owner_id);
    if (!out.ok) return no(out);
    const [project, member] = await Promise.all([fleet.storage.projects.projectOfSession(row.id), fleet.storage.projects.projectsOf(id.person.id)]);
    // An agent reads the project its session started in, if its person is a member of it, and no other (SPEC 13.3): the reader's list is that one project or none, so the store's own check and the tag list hold the rule too.
    const projectId = project?.projectId ?? null;
    return { personId: id.person.id, projectId, memberOf: projectId !== null && member.some((p) => p.id === projectId) ? [projectId] : [] };
  };

  /** A search or a tag list that the index is not ready for, or a refusal of its input, as the code of SPEC 13.11. Anything else is the server's own failure. */
  const failed = (req: Request, res: Response, err: unknown): void => {
    if (err instanceof IndexingError) return void res.set('Retry-After', String(err.retryAfter)).status(503).json({ ok: false, error: err.message, code: 'indexing' });
    if (err instanceof BrainError) return refuse(req, res, 400, err.message, { code: err.code });
    throw err;
  };

  router.post('/sessions/:id/brain/search', d.requireCertificate, jsonBody({ limit: '64kb' }), asyncHandler(async (req, res) => {
    const who = await reader(req, res);
    if (!who) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    const bad = (why: string): void => refuse(req, res, 400, why, { code: 'invalid' });
    if (typeof body.query !== 'string') return bad('query must be text');
    if (body.type !== undefined && !(BRAIN_TYPE_NAMES as readonly unknown[]).includes(body.type)) return bad('type is user, feedback, project or reference');
    if (body.kind !== undefined && body.kind !== 'personal' && body.kind !== 'project') return bad('kind is personal or project');
    if (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.some((t) => typeof t !== 'string'))) return bad('tags is a list of text');
    if (body.exclude !== undefined && (!Array.isArray(body.exclude) || body.exclude.some((t) => typeof t !== 'string'))) return bad('exclude is a list of ids');
    if (body.limit !== undefined && (typeof body.limit !== 'number' || !Number.isFinite(body.limit))) return bad('limit is a number');
    const type = body.type as BrainType | undefined;
    const kind = body.kind as 'personal' | 'project' | undefined;
    const tags = body.tags as string[] | undefined;
    const exclude = body.exclude as string[] | undefined;
    const reference = str(body.reference);
    const cursor = str(body.cursor);
    try {
      const page = await fleet.brainSearch.search(who, {
        query: body.query,
        ...(type ? { type } : {}),
        ...(kind ? { kind } : {}),
        ...(body.globalOnly === true ? { globalOnly: true } : {}),
        ...(tags ? { tags } : {}),
        ...(reference !== undefined ? { reference } : {}),
        ...(exclude ? { exclude: new Set(exclude.slice(0, 200)) } : {}),
        ...(typeof body.limit === 'number' ? { limit: body.limit } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
      });
      res.set('Cache-Control', 'no-store').json({ ok: true, ...page });
    } catch (err) {
      failed(req, res, err);
    }
  }));

  router.get('/sessions/:id/brain/tags', d.requireCertificate, asyncHandler(async (req, res) => {
    const who = await reader(req, res);
    if (!who) return;
    res.set('Cache-Control', 'no-store').json({ ok: true, tags: await fleet.brainSearch.tags(who) });
  }));
}

export function mountBrainBrowserRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet, logger } = d;
  const store = fleet.storage.brainAccess;
  const now = fleet.now;

  /** The signed-in person; the admin secret has no reporters of its own. Otherwise answers and returns null. */
  const viewer = async (req: Request, res: Response): Promise<{ id: number; actor: string } | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your reporters' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: 'the admin secret has no reporters of its own: sign in with your own name and token' });
      return null;
    }
    return { id: v.personId, actor: v.actor };
  };

  /** One of the person's own reporters by key, or a 404 that does not say whether another person has it. */
  const mine = async (req: Request, res: Response, me: { id: number }): Promise<string | null> => {
    const key = String(req.params.reporterKey ?? '');
    const found = key.length >= 1 && key.length <= 383 ? (await fleet.peers.reporters.ofOwner(me.id)).find((r) => r.key === key && !r.adminSecret) : undefined;
    if (!found) {
      res.status(404).json({ ok: false, error: 'no reporter of yours has that key' });
      return null;
    }
    return found.key;
  };

  browser.get('/brain/access', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const [reporters, modes, projects, grants] = await Promise.all([fleet.peers.reporters.ofOwner(me.id), store.modesOf(me.id), fleet.storage.projects.projectsOf(me.id), store.agentGrantsOf(me.id)]);
    const settingOf = new Map(modes.map((m) => [m.reporterKey, m]));
    const maintained = projects.filter((p) => p.maintainer).map((p) => ({ id: p.id, name: p.name }));
    res.set('Cache-Control', 'no-store').json({
      on: fleet.brain.adminOn(),
      reporters: reporters
        .filter((r) => !r.adminSecret)
        .sort((a, b) => a.machine.localeCompare(b.machine) || a.key.localeCompare(b.key))
        .map((r) => {
          // The mode they chose (Sync until they pick), and whether the brain is on for the machine: what sessions do is the lowest of that, the machine's option and the Admin's flag.
          const set = settingOf.get(r.key);
          const mode = set?.chosen ?? 'sync';
          const on = set?.on ?? false;
          const option = fleet.brain.optionOf(r.key);
          return { key: r.key, machine: r.machine, os: r.os, version: r.version, option, mode, on, effective: fleet.brain.effective(on ? mode : 'off', option) };
        }),
      projects: maintained,
      others: projects.filter((p) => !p.maintainer).map((p) => p.name),
      // Only where the person is still a maintainer: leaving the project ends the permission (SPEC 13.3).
      agents: grants.filter((g) => maintained.some((p) => p.id === g.projectId)).map((g) => ({ reporterKey: g.reporterKey, projectId: g.projectId })),
    });
  }));

  browser.put('/brain/access/:reporterKey', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    const key = me && (await mine(req, res, me));
    if (!me || key === null || key === undefined) return;
    // `on` turns the brain on (back to the mode they chose) or off; `mode` sets the mode, and `off` there is the same as `on: false`.
    const body = (req.body ?? {}) as { mode?: unknown; on?: unknown };
    const was = await store.modeOf(key);
    let mode: BrainMode;
    if (body.on !== undefined) {
      if (typeof body.on !== 'boolean') return void res.status(400).json({ ok: false, error: 'on must be true or false', path: '$.on' });
      mode = body.on ? was.chosen : 'off';
    } else if (typeof body.mode === 'string' && (BRAIN_MODES as readonly string[]).includes(body.mode)) mode = brainModeOf(body.mode);
    else return void res.status(400).json({ ok: false, error: 'mode must be off, sync or memory', path: '$.mode' });
    await store.setMode(me.id, key, mode, now());
    const after = await store.modeOf(key);
    fleet.brainAccessChanged();
    if (was.mode !== after.mode || was.chosen !== after.chosen) logger.info('brain.mode_set', `podium: ${me.actor} set the brain to ${after.mode} on one of their reporters`, { person_id: me.id, reporter: key, mode: after.mode, was: was.mode });
    res.json({ ok: true, mode: after.chosen, on: after.on });
  }));

  browser.put('/brain/access/:reporterKey/agents/:projectId', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    const key = me && (await mine(req, res, me));
    if (!me || key === null || key === undefined) return;
    const projectId = /^\d{1,12}$/.test(String(req.params.projectId)) ? Number(req.params.projectId) : null;
    const allow = (req.body as { allow?: unknown } | undefined)?.allow;
    if (projectId === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    if (typeof allow !== 'boolean') return void res.status(400).json({ ok: false, error: 'allow must be true or false', path: '$.allow' });
    // Only a maintainer of the project gives it, and only while they are one. Taking it back needs no role, so a stale grant of a person who left the project can still be cleared.
    if (allow && !(await fleet.storage.projects.maintainerOf(projectId, me.id))) return void res.status(403).json({ ok: false, error: 'you are not a maintainer of this project', code: 'not-a-maintainer' });
    const changed = await store.setAgentMayAct(me.id, key, projectId, allow, now());
    if (changed) fleet.brainAccessChanged();
    if (changed) logger.info('brain.agent_permission', `podium: ${me.actor} ${allow ? 'allowed' : 'stopped'} agents of one of their reporters acting as maintainer`, { person_id: me.id, reporter: key, project_id: projectId, allow });
    res.json({ ok: true, allow });
  }));
}
