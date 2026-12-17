// A project's page for the console and the asks to maintain it (#1404, SPEC 13.3 and 13.8, the board of the project requests, Q13 to Q23): what a member, a maintainer and an Admin each see of the project (who maintains it, whether it has
// no maintainer, their own ask, how many requests wait and how many memories flags hold back), the ask to maintain and its withdrawal, the open asks, and the memories flags have touched. Counts, names and states: never a memory's text.
// A member asks on any project they belong to, whether or not it has maintainers; asking changes nobody's role, and only an Admin appoints. The notices of an ask are in `brainRequests.ts`.
import type { Request, Router } from 'express';
import { BrainRequests } from './brainRequests.js';
import { consoleDoor } from './brainRequestRoutes.js';
import { Refused, invalid } from './brainMemoryRoutes.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import type { MaintainAsk } from '../storage/projectRows.js';
import { MAX_PAGE_SIZE } from '../storage/rows.js';
import { flagReasonTip } from '../storage/brainRows.js';

const ID = /^\d{1,12}$/;
/** The most memories read to count those held back by flags, and to list those flagged. */
const SCAN_PAGES = 10;

/** What the asker is waiting for, in the words of the board: a maintainer, or a decision from the maintainers the project had when they asked. */
const waitingFor = (a: MaintainAsk): string => (a.madeWhenNoMaintainer ? 'a maintainer' : 'a decision from the maintainers');

const askView = (a: MaintainAsk | undefined) =>
  a === undefined
    ? { state: 'none' as const }
    : a.endedAt === null
      ? { state: 'waiting' as const, askedAt: a.createdAt, waitingFor: waitingFor(a), madeWhenNoMaintainer: a.madeWhenNoMaintainer }
      : { state: 'ended' as const, askedAt: a.createdAt, endedAt: a.endedAt, howEnded: a.howEnded };

export function mountProjectStateRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;
  const projects = fleet.storage.projects;
  const requests = new BrainRequests(d);
  // For the signed-in viewer: the credential is read before anything else is done, and a refusal is answered with its code.
  const { run: viewer } = consoleDoor(d, h);

  const projectOf = (req: Request): number => {
    const id = typeof req.params.projectId === 'string' && ID.test(req.params.projectId) ? Number(req.params.projectId) : 0;
    if (id === 0) throw invalid('bad project id');
    return id;
  };

  // The project's page: who maintains it, and what the person is owed there. A member reads it; an Admin who is not a member reads its name, its maintainers, the asks and the counts, and nothing a member wrote.
  browser.get('/brain/projects/:projectId', viewer(async (a, req, res) => {
    const projectId = projectOf(req);
    const project = await projects.get(projectId);
    const member = a.reader.memberOf.includes(projectId);
    // A project that is not there is not found to an Admin, who may read any project, and the same refusal as one the person may not read to everyone else, so the answer does not say whether it exists.
    if (!project && a.admin) throw new Refused(404, 'not-found', 'No such project');
    if (!project || (!member && !a.admin)) throw new Refused(403, 'not-a-member', 'You are not a member of this project. An Admin adds you to one of its groups.');
    const maintainers = await requests.maintainerNames(projectId);
    const maintainer = member && (await requests.maintains(a, projectId));
    const personMaintains = member && (await projects.maintainerOf(projectId, a.personId));
    const brain = fleet.brainFor(a.toucher);
    const open = await brain.listRequests({ projectId, states: ['open'] }, { page: 1, pageSize: 1 });
    const mine = member ? await brain.listRequests({ projectId, requesterId: a.personId, states: ['open'] }, { page: 1, pageSize: 1 }) : null;
    const ask = member ? await projects.askOf(projectId, a.personId) : undefined;
    const asks = personMaintains || a.admin ? await projects.openAsks(projectId) : null;
    // How many memories flags hold back from the members: a count, with no name and no text (Q14). The listing reads the project as a maintainer would, and shows nothing of it.
    let held = 0;
    if (member) {
      const reader = { personId: a.personId, projectId: null, memberOf: [projectId], maintainerOf: [projectId], console: true };
      for (let page = 1; page <= SCAN_PAGES; page++) {
        const got = await brain.listReadable(reader, { sort: 'changed', kind: 'project', project: projectId }, { page, pageSize: MAX_PAGE_SIZE });
        held += got.rows.filter((m) => m.hidden).length;
        if (page * got.pageSize >= got.total) break;
      }
    }
    res.json({
      ok: true,
      project: { id: project.id, name: project.name },
      you: { member, maintainer: personMaintains, actsAsMaintainer: maintainer, admin: a.admin, canAsk: member, canSendRequests: member, canDecide: maintainer },
      maintainers: { count: maintainers.length, names: maintainers },
      // A project with no maintainer says so to its members and to the Admins: requests wait, and members can still send them.
      noMaintainer: maintainers.length === 0,
      requests: { pending: open.total, ...(mine ? { mine: mine.total } : {}) },
      held,
      // The Admin's limit of flags that hide a project memory, for the dialogs that say so.
      limits: { flagsToHide: (await brain.brainLimits()).flagsToHide },
      ask: askView(ask),
      ...(asks === null ? {} : { openAsks: asks.length }),
    });
  }));

  browser.post('/brain/projects/:projectId/ask', viewer(async (a, req, res) => {
    const ask = await requests.ask(a, projectOf(req));
    res.status(201).json({ ok: true, ask: askView(ask) });
  }));

  browser.delete('/brain/projects/:projectId/ask', viewer(async (a, req, res) => {
    const ask = await requests.withdrawAsk(a, projectOf(req));
    res.json({ ok: true, ask: askView(ask) });
  }));

  // Who asked and is waiting, for the maintainers of the project and for the Admins, who appoint. Names and times only.
  browser.get('/brain/projects/:projectId/asks', viewer(async (a, req, res) => {
    const projectId = projectOf(req);
    const project = await projects.get(projectId);
    const member = a.reader.memberOf.includes(projectId);
    if (!project || !(a.admin || (member && (await projects.maintainerOf(projectId, a.personId))))) throw new Refused(403, 'not-a-maintainer', 'Only a maintainer of the project or an Admin reads who asked to maintain it.');
    res.json({ ok: true, project: { id: project.id, name: project.name }, asks: (await projects.openAsks(projectId)).map((x) => ({ id: x.id, personId: x.personId, person: x.personName, askedAt: x.createdAt, waitingFor: waitingFor(x) })) });
  }));

  // The memories of the project that flags have touched, for its maintainers only: how many different people flagged each, whether it is held back (`hidden`), and who flagged and when (`flaggedBy`, and the reason each gave cut at 160 characters for the tip, #1586; the memory's page has the full text).
  // A member sees a count on the project's page and nothing of who.
  browser.get('/brain/projects/:projectId/flagged', viewer(async (a, req, res) => {
    const projectId = projectOf(req);
    await requests.mustMaintain(a, projectId);
    // Only a maintainer gets here, so an Admin is a member acting as one: the Admin log says it and no one is told (DECISIONS 82). A read that cannot be recorded is not made.
    if (a.admin && a.viewer) await requests.record(a.viewer, projectId, 'flag-reason');
    const brain = fleet.brainFor(a.toucher);
    const rows: { id: string; name: string; flaggers: number; hidden: boolean; state: string; updatedAt: number; flaggedBy: { personId: number; person: string; at: number; reason: string | null }[] }[] = [];
    for (let page = 1; page <= SCAN_PAGES; page++) {
      const got = await brain.listReadable(await requests.readerOf(a), { sort: 'changed', kind: 'project', project: projectId }, { page, pageSize: MAX_PAGE_SIZE });
      for (const m of got.rows) if (m.flaggers > 0) rows.push({ id: m.id, name: m.name, flaggers: m.flaggers, hidden: m.hidden, state: m.state, updatedAt: m.updatedAt, flaggedBy: (await brain.flaggers(m.id)).map((x) => ({ personId: x.personId, person: x.personName, at: x.t, reason: flagReasonTip(x.reason) })) });
      if (page * got.pageSize >= got.total) break;
    }
    res.json({ ok: true, total: rows.length, rows: rows.sort((x, y) => Number(y.hidden) - Number(x.hidden) || y.flaggers - x.flaggers || x.name.localeCompare(y.name)) });
  }));
}
