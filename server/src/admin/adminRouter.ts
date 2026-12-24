// The Admin API, mounted at /api/admin (issue #36). Opened with the admin secret (PODIUM_TOKEN); after that a random session id
// lives in an HttpOnly, SameSite=Strict cookie and in this process's memory only. A restart, a secret rotation (which needs a
// restart) or ten idle minutes ends it. Nothing here ever returns, logs or stores a token or the secret: a token is shown once,
// in the response that creates or rotates it.
import { randomBytes } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { jsonBody } from '../jsonBody.js';
import type { AdminActs } from '../fleet/adminActs.js';
import type { CredentialReplacements } from '../fleet/credentialReplacements.js';
import { MAX_PAGE_SIZE, PEOPLE_SORTS, GROUP_SORTS, ARCHIVED_CHANNEL_SORTS, MACHINE_SORTS, MEMBER_SORTS, MAX_GROUP_IDS, type ListIn, type PersonMembership, type GroupSummary, ADMIN_SECRET_ACTOR, PeopleError, type ChannelDeleteResult, NOTICES,isNoticeId, REPORTER_STATES, FEATURES, isFeatureId, RESPOND, type PersonRow, type ForgetSetting, type IgnoreKind, type ReporterState } from '../storage/rows.js';
import { sourceOf } from '../fleet/routeGate.js';
import type { ActivityHistoryApi, AdminStopKindName, ChatSettingsApi, PeerStoreApi, PeopleStoreApi, PersonCertsApi, ProjectStoreApi, ReporterStoreApi, SessionRecordingsApi, Storage } from '../storage/types.js';
import { asyncHandler, type NamedParams } from '../fleet/asyncHandler.js';
import { mountProjectRoutes } from './adminProjects.js';
import { mountMemoryAdminRoutes, type BrainAdminDeps } from './adminMemories.js';
import { AccessWatch } from './accessWatch.js';
import { checkNameToken } from '../fleet/nameToken.js';
import type { RespondBridge } from '../fleet/respondBridge.js';
import { serverBuild, serverNightly } from '../fleet/build.js';
import { serverVersion } from '../fleet/compat.js';
import { buildAbout } from './about.js';
import type { LiveActivityHistorySettings, LiveFeatureFlags, LiveModelPrices, LiveRecordingSettings, LiveWallSettings } from '../fleet/liveSettings.js';
import { PRICES_AS_OF, type PriceSet } from '../fleet/pricing.js';
import { Lockout } from '../fleet/lockout.js';
import { CHAT_ONLY, isPersonChat, messageView, rangeOf } from '../fleet/peerRoutes.js';
import { createReportRouter } from '../fleet/reportRoutes.js';
import { stoppedFeatureCount, type ReportDeps } from '../fleet/reports.js';
import { PEER_LEVELS, shortId, type PeerLevel } from '../fleet/protocol.js';
import type { Actor, Refusal } from '../fleet/peerTypes.js';
import type { RequestSubject } from '../fleet/requestReads.js';
import type { ServingRenewer } from '../tlsRenew.js';
import type { LiveTlsSettings } from '../tlsLive.js';
import type { CaRotation } from '../tlsServer.js';
import { TlsError } from '../tlsCa.js';
import { CROSS_DAYS } from '../tlsRotation.js';
import { fileSafe, issueConfigFor, type ConfigFile, type PersonIssuer } from '../tlsPeople.js';
import { sizeText } from '../fleet/sizeText.js';
import { capWords, countWords, policyWords } from '../fleet/activityHistoryWords.js';
import { ACTIVITY_LOG_KINDS, type ActivityHistoryState, type StoredDeleteBody, type StoredDeleteResult, type StoredFilter } from '../fleet/activityHistoryTypes.js';
import { parseDeleteBody, parseFilter, parsePaging, parseSettings } from '../fleet/activityHistoryInput.js';
import type { RecordingState } from '../fleet/protocol.js';
import { answerDelete, cancelDelete, expireDue, requestDelete, type ChannelDeleteDeps, type DeleteLog } from '../fleet/channelDelete.js';
import { createLogger, loggerFromLine, type Fields, type Logger } from '../logging/logger.js';
import { SEARCH_LOG_KIND, redactSearchLog } from '../fleet/projectReadWords.js';

/** How long the stopped-features count is kept before the report is read again (#724). */
const STOPPED_CACHE_MS = 5 * 60_000;

export interface AdminRouterOptions {
  /** The admin secret. null when the server runs without authentication: Admin is then switched off. */
  secret: string | null;
  /** The storage's transaction, for the Admin changes that read, decide and write (revoking the last Administrator, say) as one step. */
  storage: Pick<Storage, 'tx'> & Partial<Pick<Storage, 'fleet' | 'brain' | 'accessAlerts'>>;
  people: PeopleStoreApi;
  /** The projects of the brain (#1396): names, groups and maintainers. Without it the Memory projects routes are not mounted. */
  projects?: ProjectStoreApi;
  /** What the Admin's routes over the brain's memories reach (#1403): reads that tell the people they belong to, deletes and purges. Without it, or without the projects, those routes are not mounted. */
  brainAdmin?: BrainAdminDeps;
  /** Called when who is a member or a maintainer of a project changed (#1395): My reporters reads the brain's switches again. */
  onBrainAccessChanged?: () => void;
  /** A membership changed or a group was deleted (#1491): open consoles read the wall's groups again. The rename (#1487) and unarchive (#1511) routes call it too. */
  onGroupsChanged?: () => void;
  /** A change was written that tells people of a group's channel (#1488: a membership, a revoke or restore, an archive): open consoles read their notices again. Called after the change has committed. */
  onGroupNoticesChanged?: () => void;
  /** A change was written that gives or takes a person's access to a project, or an alert was raised (#1433): open consoles read their access notices again. Called after the change has committed. */
  onAccessNoticesChanged?: () => void;
  /** The asks to maintain a project that an appointment ended (#1404), for the notices of them. */
  onAsksEnded?: (projectId: number, asks: import('../storage/projectRows.js').MaintainAsk[], appointed: string) => void | Promise<void>;
  /** The wall's notice switches. Without it the Settings tab has nothing to change. */
  wall?: LiveWallSettings;
  /** The Admin's model prices (issue #117). Without it the Model prices group has nothing to change. */
  prices?: LiveModelPrices;
  /** The server-wide feature flags (#118). Without it the Feature flags group has nothing to change. */
  features?: LiveFeatureFlags;
  /** Every reporter the server has heard from (#142). Without it the Reporters tab has nothing to list. */
  reporters?: ReporterStoreApi;
  /** Orchestrator messaging (#347): the limits, a reporter's links, proposals, Pause all links and the conversations. */
  peers?: PeerStoreApi;
  /** The Chat limits (#1034): kept in the settings table. Without it the Chat settings are not offered. */
  chat?: ChatSettingsApi;
  /** Keeps an Admin's pause, resume or removal of a person's links owed to them and shown in their reporter sessions until they have seen it (#1077, #1328). Returns how many live sessions show it now. */
  stopOwed?: (admin: { name: string; id: number | null }, ownerId: number, kind: AdminStopKindName, what: string) => Promise<number>;
  /** Records an Admin's read of a conversation between agents and tells its people, before the text is answered (#1072). False when there is no such conversation. Without it the text is not served. */
  noteConversationRead?: (viewer: { name: string; actor: string; admin: boolean; personId: number | null }, a: string, b: string) => Promise<boolean>;
  /** An Admin's reads of the words of a request between a person's own reporters (#1389): `note` records one and tells the person (resolving with how many of their live sessions show it), `ping` keeps it live. Without it the words are not served. */
  requestReads?: {
    note: (viewer: { name: string; actor: string; admin: boolean; personId: number | null }, ownerId: number, requestId: string, subject: RequestSubject) => Promise<number>;
    ping: (viewer: { name: string; actor: string; admin: boolean; personId: number | null }, ownerId: number, requestId: string) => Promise<boolean>;
  };
  /** The Activity history (#432): its store and the Admin's choice. Without it the Activity history routes answer 404. */
  activityHistory?: { history: ActivityHistoryApi; settings: LiveActivityHistorySettings };
  /** Built-in TLS (#577, T4): the serving certificate's settings and its renewer. TLS is always on (#683), so the getters answer once the listener is up. Without this the certificate routes answer 404. */
  certificates?: {
    settings: LiveTlsSettings;
    renewer: () => ServingRenewer;
    /** People's certificates (#583, T5): the store, and what it takes to issue one. Without it the person certificate routes answer 404. */
    people?: { store: PersonCertsApi; issuer: () => PersonIssuer };
    /** Rotating and retiring the CA (#588). Without it those two routes answer 404. */
    rotation?: () => CaRotation;
  };
  /** Session recording (#353): the store, the Admin's limits and a way to tell open consoles a recording changed. Without it the recording routes answer 404. */
  recordings?: { service: SessionRecordingsApi; settings: LiveRecordingSettings; changed: (sessionId: string) => void };
  /** Tells a person when an Admin stops or deletes their things (#1078). Without it the acts are only in the Admin log. */
  adminActs?: AdminActs;
  /** Records a replaced credential and tells the person and the maintainers of their projects (#1434). Rotate token, Issue new token and Reissue config show the new credential to the Admin, so each is recorded in the same step as the change. */
  credentials?: CredentialReplacements;
  /** What the Reporting pages read (#484). Without it the report routes are not mounted. */
  reports?: ReportDeps;
  now?: () => number;
  /** Idle time before a session ends. */
  idleMs?: number;
  /** Wrong tries before a source is locked out, and for how long. */
  maxFails?: number;
  lockMs?: number;
  /** The wrong-try counter, shared with the console's sign-in to respond (#206). Made from maxFails and lockMs when absent. */
  lockout?: Lockout;
  /** Lets a browser already signed in to respond as an Administrator open Admin without signing in again (#215). */
  respondBridge?: RespondBridge;
  /** Called when the Admin turns Respond from Podium on, for the plain-HTTP warning (#306). */
  onRespondOn?: () => void;
  /** Called after a successful save of the Activity history setting, so open consoles get a fresh snapshot. */
  onActivityHistoryChanged?: () => void;
  /** How long the admin log is kept (#303); `GET /log` reports it so the Admin page can say so. */
  logRetainMs?: number;
  /** The server's logger (#140): each Admin change is an `admin.<action>` event with the source address. */
  logger?: Logger;
  /** A plain line sink, kept for callers from before the logger. */
  log?: (line: string) => void;
}

const COOKIE = 'podium_admin';
/** The second cookie of an Admin session (#1547): a random value of its own that only finds the session when someone signs in to the console. The Admin cookie is scoped to `/api/admin` and never reaches that route. */
const REF_COOKIE = 'podium_admin_ref';
const MAX_SESSIONS = 20;
/** A page puts this on what it asks again by itself (#1389). Such a request is not activity: whatever it holds, it can only let a session end sooner. */
const BACKGROUND_HEADER = 'x-podium-background';
export const ADMIN_IDLE_MS = 10 * 60_000;

function readCookie(req: Request, name: string): string | null {
  for (const part of (req.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const idParam = (v: string): number | null => (/^\d{1,12}$/.test(v) ? Number(v) : null);

/** A person as the Admin UI sees one: never the hash or any of the secret. The token is named by `pdm_<key id>` (#218). */
function publicPerson(p: PersonRow) {
  return {
    id: p.id,
    name: p.name,
    credential: `pdm_${p.keyId}`,
    createdAt: p.createdAt,
    rotatedAt: p.rotatedAt,
    revokedAt: p.revokedAt,
    lastReportAt: p.lastReportAt,
  };
}

/** The ids of a comma-separated query value, or null when it is not a list of at most `MAX_GROUP_IDS` ids. Absent is an empty list. */
function idList(v: unknown): number[] | null {
  if (v === undefined || v === '') return [];
  if (typeof v !== 'string') return null;
  const parts = v.split(',');
  if (parts.length > MAX_GROUP_IDS) return null;
  const ids = parts.map(idParam);
  return ids.every((id): id is number => id !== null) ? ids : null;
}

/**
 * The search, sort, direction and page of a list request, or null (answered 400) for a sort the list does not offer or a direction that
 * is neither. A page or size that is not a number takes the list's default.
 */
function listQuery<S extends string>(req: Request, res: Response, sorts: readonly S[]): (ListIn<S> & { page: number; pageSize: number }) | null {
  const { q, sort, dir } = req.query;
  if (sort !== undefined && !sorts.includes(sort as S)) {
    res.status(400).json({ ok: false, error: `sort must be one of: ${sorts.join(', ')}` });
    return null;
  }
  if (dir !== undefined && dir !== 'asc' && dir !== 'desc') {
    res.status(400).json({ ok: false, error: 'dir must be asc or desc' });
    return null;
  }
  return { q: typeof q === 'string' ? q : '', sort: sort as S | undefined, dir, page: Number(req.query.page), pageSize: Number(req.query.pageSize) };
}

export function createAdminRouter(opts: AdminRouterOptions): Router {
  const { people, wall, prices, features, reporters, peers, chat, storage } = opts;
  const now = opts.now ?? Date.now;
  const idleMs = opts.idleMs ?? ADMIN_IDLE_MS;
  const maxFails = opts.maxFails ?? 5;
  const lockMs = opts.lockMs ?? 15 * 60_000;
  const logger = opts.logger ?? (opts.log ? loggerFromLine(opts.log) : createLogger({ secrets: opts.secret ? [opts.secret] : [] }));
  // session id -> last activity, the administrator who opened it (null for the admin secret), what the sign-in route knows it by, and whether another sign-in ended it
  const sessions = new Map<string, { last: number; personId: number | null; ref: string; ended?: boolean }>();
  const lockout = opts.lockout ?? new Lockout(now, maxFails, lockMs);
  const router = Router();
  /** The join, read and leave alert (#1433): what each of an Admin's acts gave or took, so the store can open and close its windows. Without the projects or the alert store there is nothing to watch. */
  const watch = opts.projects && storage.accessAlerts ? new AccessWatch({ people, projects: opts.projects, accessAlerts: storage.accessAlerts }, now, () => opts.onAccessNoticesChanged?.()) : undefined;

  /**
   * An Admin Log entry, and the same change as an `admin.<kind>` log event. The event carries the action, the
   * source address and the ids in `fields`, never the entry's free text (names, prices) or a token.
   */
  const audit = async (req: Request, kind: string, detail: string, fields: Fields = {}, actor?: string | null): Promise<void> => {
    const src = sourceOf(req);
    await people.log(kind, detail, src, now(), actor === undefined ? await actorOf(req) : actor);
    logger.log(kind === 'unlock_failed' ? 'warn' : 'info', `admin.${kind}`, `podium: admin ${kind.replace(/_/g, ' ')} from ${src}`, { action: kind, source: src, ...fields });
  };

  /** Who an unlocked request is from: the administrator's name, or the admin secret. Null when there is no open session. */
  async function actorOf(req: Request): Promise<string | null> {
    const sid = readCookie(req, COOKIE);
    const s = sid ? sessions.get(sid) : undefined;
    if (!s) return null;
    return s.personId === null ? ADMIN_SECRET_ACTOR : ((await people.getPerson(s.personId))?.name ?? null);
  }

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/session', asyncHandler(async (req, res) => {
    const unlocked = opts.secret !== null && await sessionValid(req);
    // Who this Admin session is, so a page can say "yourself" (#1390): null for the admin secret and when locked.
    const sid = readCookie(req, COOKIE);
    const personId = unlocked && sid ? (sessions.get(sid)?.personId ?? null) : null;
    // Why a locked page's session is gone, when another person's sign-in ended it (#1547).
    const ended = !unlocked && sid && sessions.get(sid)?.ended ? ('another-sign-in' as const) : undefined;
    res.json({ enabled: opts.secret !== null, unlocked, personId, ended, version: serverVersion(), build: serverBuild(), nightly: serverNightly() });
  }));

  // What the console's top bar shows an unlocked Admin (#724): how many features stopped after a harness update. It never counts as Admin activity, so asking for it
  // every few minutes does not hold off the idle lock, and a locked page learns nothing. The count is kept for a few minutes: the report reads the rollups.
  let stopped: { at: number; n: number } | null = null;
  router.get('/notice', asyncHandler(async (req, res) => {
    if (opts.secret === null || !opts.reports || !(await sessionValid(req, false))) return void res.json({ unlocked: false });
    if (stopped === null || now() - stopped.at > STOPPED_CACHE_MS) {
      // A failed read is not kept: the next ask tries again, and the pill shows nothing until one works.
      try {
        stopped = { at: now(), n: await stoppedFeatureCount(opts.reports) };
      } catch {
        return void res.json({ unlocked: true, stopped: 0 });
      }
    }
    res.json({ unlocked: true, stopped: stopped.n });
  }));

  // Admin is off without a token: the console is open to everyone who can reach it, so there is nothing to gate it with.
  router.use((_req, res, next) => {
    if (opts.secret === null) {
      res.status(403).json({ ok: false, error: 'Admin is off: the server is running without a token. Start it with one.' });
      return;
    }
    next();
  });

  // Cross-site protection: no CORS is offered, a change must carry a header a page on another site cannot add without a
  // preflight, and an Origin that is not this server is refused. The cookie is SameSite=Strict on top of that.
  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const origin = req.get('origin');
    let sameOrigin = true;
    if (origin) {
      try {
        sameOrigin = new URL(origin).host === req.get('host');
      } catch {
        sameOrigin = false;
      }
    }
    if (!sameOrigin || req.get('x-podium-admin') !== '1') {
      res.status(403).json({ ok: false, error: 'cross-site request refused' });
      return;
    }
    next();
  });

  // The Activity history delete takes up to 200 session ids, so its own parser (below) has a larger limit.
  const STORED_DELETE = '/stored-activity/delete';
  const smallJson = jsonBody({ limit: '8kb' });
  router.use((req, res, next) => (req.path === STORED_DELETE ? next() : smallJson(req, res, next)));

  /** Whether the request holds an open Admin session. `touch` false, or the background header, reads it without counting as activity, so a page that only asks does not hold off the idle lock. */
  async function sessionValid(req: Request, touch = true): Promise<boolean> {
    const sid = readCookie(req, COOKIE);
    if (!sid) return false;
    const s = sessions.get(sid);
    if (s === undefined || s.ended) return false;
    // A session an administrator opened ends the moment they leave Administrators or their token is revoked.
    if (now() - s.last > idleMs || (s.personId !== null && !(await people.isAdministrator(s.personId)))) {
      sessions.delete(sid);
      return false;
    }
    // A lock or another person's sign-in that came in while the person was being read ends this session: do not put it back.
    if (!sessions.has(sid) || s.ended) return false;
    if (!touch || req.get(BACKGROUND_HEADER) !== undefined) return true;
    sessions.delete(sid); // re-insert so the oldest entry is the least recently used, which is the one evicted at the cap
    s.last = now();
    sessions.set(sid, s);
    return true;
  }

  // Another person signing in to the console ends the Admin session this browser holds (#1547): the same person is the same id, and the admin secret, which has
  // none, is kept only by a sign-in with the secret. The entry stays, marked, so the page that held it is told why and does not reopen from the new sign-in.
  if (opts.respondBridge) {
    opts.respondBridge.signedIn = (req, personId) => {
      const ref = readCookie(req, REF_COOKIE);
      if (!ref) return;
      for (const s of sessions.values()) if (s.ref === ref && s.personId !== personId) s.ended = true;
    };
  }

  /** Opens a session for an Administrator (a person's id) or the admin secret (null), sets its cookie and logs it. */
  async function openSession(req: Request, res: Response, personId: number | null): Promise<void> {
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
    const sid = randomBytes(32).toString('hex');
    const ref = randomBytes(32).toString('hex');
    sessions.set(sid, { last: now(), personId, ref });
    res.cookie(COOKIE, sid, { httpOnly: true, sameSite: 'strict', path: '/api/admin', secure: req.secure });
    // Sent on every path, so the console's sign-in receives it however its route is spelled. It names the session to end and opens nothing.
    res.cookie(REF_COOKIE, ref, { httpOnly: true, sameSite: 'strict', path: '/', secure: req.secure });
    const person = personId === null ? undefined : await people.getPerson(personId);
    await audit(req, 'unlock','Admin unlocked', person ? { person_id: person.id } : {}, person ? person.name : ADMIN_SECRET_ACTOR);
    res.json({ ok: true });
  }

  router.post('/unlock', asyncHandler(async (req, res) => {
    const src = sourceOf(req);
    const lockedFor = lockout.lockedFor(src);
    if (lockedFor > 0) {
      res.status(429).json({ ok: false, error: 'too many wrong tries', retryAfterSec: Math.ceil(lockedFor / 1000) });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!name || !token) {
      res.status(400).json({ ok: false, error: 'enter your name and your token' });
      return;
    }
    // The admin secret with the name Admin, or the token of a person in Administrators with their name (issues #172, #215).
    // Both count toward the same lockout when wrong, and the answer never says which part was wrong.
    const found = await checkNameToken(people, opts.secret, name, token);
    // Wrong tries counted against this address while the person was being read: a lockout reached meanwhile refuses this one too, right or wrong.
    const lockedNow = lockout.lockedFor(src);
    if (lockedNow > 0) {
      res.status(429).json({ ok: false, error: 'too many wrong tries', retryAfterSec: Math.ceil(lockedNow / 1000) });
      return;
    }
    const administrator = found?.person && (await people.isAdministrator(found.person.id)) ? found.person : undefined;
    if (found && (administrator || found.person === null)) {
      lockout.succeed(src);
      opts.respondBridge?.release(req, administrator?.id ?? null); // the person just proved who they are, so the idle lock may let them back in (#272)
      await openSession(req, res, administrator?.id ?? null);
      return;
    }
    const { n, locked } = lockout.fail(src);
    await audit(req, 'unlock_failed', locked ? `Wrong name or token (${n}); locked for ${Math.round(lockout.lockMs / 60_000)} minutes` : `Wrong name or token (${n})`, { failures: n, locked });
    res.status(401).json({ ok: false, error: 'wrong name or token' });
  }));

  // A browser signed in to respond as an Administrator (or as Admin with the secret) opens Admin with no second sign-in (#215).
  router.post('/unlock/from-respond', asyncHandler(async (req, res) => {
    const administrator = (await opts.respondBridge?.administratorOf(req)) ?? null;
    if (!administrator) {
      res.status(401).json({ ok: false, error: 'not signed in as an Administrator' });
      return;
    }
    await openSession(req, res, administrator.personId);
  }));

  // Everything below needs an unlocked session. The ping of an open read (#1389) needs it too but is not activity: counted, words left on screen would hold the lock off for good.
  const PING = /^\/reporters\/[^/]+\/peers\/requests\/[^/]+\/reading\/?$/i;
  router.use(asyncHandler(async (req, res, next) => {
    if (PING.test(req.path) ? await sessionValid(req, false) : await sessionValid(req)) return next();
    res.status(401).json({ ok: false, error: 'locked' });
  }));

  router.post('/lock', (req, res) => {
    const sid = readCookie(req, COOKIE);
    if (sid) sessions.delete(sid);
    opts.respondBridge?.hold(req); // a reload must not reopen Admin from the console sign-in (#272)
    res.clearCookie(COOKIE, { path: '/api/admin' });
    res.clearCookie(REF_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  const fail = (res: Response, err: unknown) => {
    if (err instanceof PeopleError) {
      res.status(err.code === 'duplicate' || err.code === 'archived' ? 409 : err.code === 'not_found' ? 404 : 400).json({ ok: false, error: err.message });
      return;
    }
    logger.error('request.failed', `podium: admin request failed: ${(err as Error).message}`, { route: '/api/admin', reason: (err as Error).message, status: 500 });
    res.status(500).json({ ok: false, error: 'failed' });
  };
  const paging = (req: Request) => ({ page: Number(req.query.page), pageSize: Number(req.query.pageSize) });

  // ---- people ---------------------------------------------------------------------------------

  router.get('/people', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, PEOPLE_SORTS);
    if (!query) return;
    const page = await people.list(query);
    // Each row also says its person's certificate (#587): the expiry the badge needs, never the key.
    const rows = await Promise.all(page.rows.map(async (r) => ({ ...r, certificate: await certificateOf(r.id) })));
    res.json({ ...page, rows, groups: await people.allGroups() });
  }));

  /** The person's live certificate, or the latest revoked one, or null when they never had one. */
  async function certificateOf(personId: number): Promise<{ notBefore: string; notAfter: string; revoked: boolean } | null> {
    const all = (await certs?.people?.store.listFor(personId)) ?? [];
    const c = all.find((x) => x.revokedAt === null) ?? all[0];
    return c ? { notBefore: new Date(c.notBefore).toISOString(), notAfter: new Date(c.notAfter).toISOString(), revoked: c.revokedAt !== null } : null;
  }

  router.post('/people', asyncHandler(async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const groupIds: unknown = req.body?.groupIds ?? [];
      if (!Array.isArray(groupIds) || groupIds.length > MAX_GROUP_IDS || groupIds.some((i) => !Number.isSafeInteger(i) || i < 1)) {
        return void res.status(400).json({ ok: false, error: `groupIds must be at most ${MAX_GROUP_IDS} group ids` });
      }
      const by = await adminRef(req);
      const { person, token, groups } = await people.createPerson(name, groupIds as number[], now(), by);
      await audit(req, 'person_created', `Added ${person.name}`, { person_id: person.id });
      for (const g of groups) await audit(req, 'group_member_added', `${person.name} added to ${g.name} (when created)`, { person_id: person.id, group_id: g.id });
      if (groups.length > 0) opts.onGroupNoticesChanged?.();
      if (groups.length > 0) {
        // A person made in groups gives every project those groups reach: a way in, if the person is an Admin (#1433).
        const adminsGroup = await people.administratorsGroupId();
        await watch?.created(person.id, { by, via: 'create', group: groups.find((g) => g.id !== adminsGroup) ?? null });
        opts.onAccessNoticesChanged?.();
      }
      const body: Record<string, unknown> = { ok: true, person: { ...publicPerson(person), groups }, token };
      // The config file comes back here too, once. A failure to make it must not lose the token, which is also shown once.
      if (certs?.people) {
        try {
          body.config = await issueAndLog(req, person, certs.people.store, certs.people.issuer());
        } catch (err) {
          const reason = (err as Error).message;
          logger.error('tls.issue_failed', `podium: could not issue a certificate to a new person: ${reason}`, { person_id: person.id, reason });
          body.configError = 'Podium could not make the certificate. Reissue the config from the person once the server log shows why.';
        }
      }
      res.status(201).json(body);
    } catch (err) {
      fail(res, err);
    }
  }));

  /**
   * A revoke takes a person out of every group they are in as far as its channel goes, and a restore puts them back (#1488): each writes a membership line there, and so one Admin log row for each group,
   * in addition to the row of the revoke or the restore itself. The members are told, and the open consoles read their notices again, only once the change has committed. The wall's groups and an open
   * channel (its new line, its people) are read again too, as for any other membership change.
   */
  async function groupAccessRows(req: Request, person: { id: number; name: string }, kind: 'group_member_added' | 'group_member_removed', why: string): Promise<void> {
    opts.onGroupsChanged?.();
    opts.onGroupNoticesChanged?.();
    for (let page = 1; ; page++) {
      const got = await people.groupsOfPerson(person.id, { page, pageSize: MAX_PAGE_SIZE });
      for (const g of got.rows) await audit(req, kind, `${person.name} ${kind === 'group_member_added' ? 'added to' : 'removed from'} ${g.name} (${why})`, { person_id: person.id, group_id: g.id });
      if (page * got.pageSize >= got.total) return;
    }
  }

  router.post('/people/:id/rotate', asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    if (id === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    try {
      // One step with the record (#1434): the new token is shown only once the person and the maintainers of their projects are on record as told, and a record that cannot be written leaves the old token as it was.
      const by = await adminRef(req);
      let settle = (): void => {};
      let restored = false;
      const out = await storage.tx(async () => {
        const before = await people.getPerson(id);
        const rotated = await people.rotate(id, now(), by);
        restored = rotated !== null && before?.revokedAt != null;
        if (rotated) settle = (await opts.credentials?.replaced(by, { id, name: rotated.person.name }, before?.revokedAt != null ? 'token_issued' : 'token_rotated')) ?? settle;
        return rotated;
      });
      // Only now that the step has committed are the caches dropped and the open consoles told.
      settle();
      if (!out) return void res.status(404).json({ ok: false, error: 'unknown person' });
      await audit(req, 'token_rotated', `Rotated the token of ${out.person.name}`, { person_id: id });
      // A rotate brings a revoked person back, which the groups they are in are told of (#1488).
      if (restored) await groupAccessRows(req, out.person, 'group_member_added', 'access restored');
      res.json({ ok: true, person: publicPerson(out.person), token: out.token });
    } catch (err) {
      fail(res, err);
    }
  }));

  router.post('/people/:id/revoke', asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    if (id === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    // One step: two Administrators revoked at once must not each find the other still active.
    let out: { p: PersonRow; certsRevoked: number; revoked: boolean } | null;
    const by = await adminRef(req);
    const reached = await watch?.reach([id]);
    try {
      out = await storage.tx(async () => {
        const p = await people.getPerson(id);
        if (!p) return null;
        await people.assertNotLastAdministrator(id);
        // Revoking the token revokes the person's certificate too, so a reporter cannot go on with the other credential (#583).
        const certsRevoked = (await certs?.people?.store.revokeFor(id, 'revoked', now())) ?? 0;
        return { p, certsRevoked, revoked: await people.revoke(id, now(), by) };
      });
    } catch (err) {
      if (err instanceof PeopleError) return fail(res, err);
      throw err;
    }
    if (!out) return void res.status(404).json({ ok: false, error: 'unknown person' });
    if (out.revoked) {
      await audit(req, 'token_revoked', `Revoked the token of ${out.p.name}${out.certsRevoked > 0 ? ' and their certificate' : ''}`, { person_id: id, certificates_revoked: out.certsRevoked });
      await groupAccessRows(req, out.p, 'group_member_removed', 'access revoked');
      if (reached) await watch?.lostAll(reached);
      opts.onAccessNoticesChanged?.();
      await acts?.onPerson(by, 'access_revoked', { id: out.p.id, name: out.p.name });
    }
    res.json({ ok: true });
  }));

  // ---- people's certificates (#583) ---------------------------------------------------------------

  const certs = opts.certificates;
  const noCertificates = (res: Response) => void res.status(404).json({ ok: false, error: 'certificates are not available here' });

  /** Issues the person a certificate and logs it (the file's content never goes in the log). Returns the file for the response. */
  async function issueAndLog(req: Request, person: PersonRow, store: PersonCertsApi, issuer: PersonIssuer): Promise<ConfigFile & { expires: string; fingerprint: string }> {
    const { file, cert } = await issueConfigFor(person, store, issuer, req.get('host'), now());
    await audit(req, 'certificate_issued',`Issued a certificate to ${person.name}`, { person_id: person.id, fingerprint_sha256: cert.fingerprint, not_after: new Date(cert.notAfter).toISOString() });
    return { ...file, expires: new Date(cert.notAfter).toISOString(), fingerprint: cert.fingerprint };
  }

  /** The person and the certificate parts; when there is no such person it has already answered. */
  async function certTarget(req: Request, res: Response): Promise<{ person: PersonRow; store: PersonCertsApi; issuer: PersonIssuer } | null> {
    const c = certs?.people;
    if (!c) {
      noCertificates(res);
      return null;
    }
    const id = idParam(typeof req.params.id === 'string' ? req.params.id : '');
    if (id === null) {
      res.status(400).json({ ok: false, error: 'bad id' });
      return null;
    }
    const person = await people.getPerson(id);
    if (!person) {
      res.status(404).json({ ok: false, error: 'unknown person' });
      return null;
    }
    return { person, store: c.store, issuer: c.issuer() };
  }

  router.post('/people/:id/certificate/reissue', asyncHandler(async (req, res) => {
    const t = await certTarget(req, res);
    if (!t) return;
    try {
      // One step with the record (#1434): the new config is shown only once the person and the maintainers of their projects are on record as told, and a record that cannot be written leaves the earlier certificate live.
      const by = await adminRef(req);
      let settle = (): void => {};
      const config = await storage.tx(async () => {
        const had = await t.store.listFor(t.person.id);
        const ended = had.find((c) => c.revokedAt === null);
        const issued = await issueAndLog(req, t.person, t.store, t.issuer);
        // A person who never had a certificate has none to replace, so nothing is recorded and nobody is told; one whose certificate was revoked still counts, since that one is being replaced.
        if (had.length > 0) settle = (await opts.credentials?.replaced(by, t.person, 'config_reissued', ended?.fingerprint)) ?? settle;
        return issued;
      });
      settle();
      // A reissue brings a revoked person back; without it certAuth would refuse the new certificate.
      if (await people.restore(t.person.id, now(), by)) {
        await audit(req, 'person_restored', `Restored ${t.person.name} by reissuing their certificate`, { person_id: t.person.id });
        await groupAccessRows(req, t.person, 'group_member_added', 'access restored');
      }
      res.json({ ok: true, config });
    } catch (err) {
      logger.error('tls.issue_failed', `podium: could not issue a certificate: ${(err as Error).message}`, { person_id: t.person.id, reason: (err as Error).message });
      res.status(500).json({ ok: false, error: 'Podium could not make the certificate. The earlier one is still valid.' });
    }
  }));

  // Only the certificate: the person's token and console sign-in are unchanged, so no administrator is locked out by it.
  router.post('/people/:id/certificate/revoke', asyncHandler(async (req, res) => {
    const t = await certTarget(req, res);
    if (!t) return;
    const n = await t.store.revokeFor(t.person.id, 'revoked', now());
    if (n > 0) await audit(req, 'certificate_revoked', `Revoked the certificate of ${t.person.name}`, { person_id: t.person.id });
    res.json({ ok: true, revoked: n });
  }));

  router.post('/people/:id/revoke-all', asyncHandler(async (req, res) => {
    const t = await certTarget(req, res);
    if (!t) return;
    let out: { n: number; tokenRevoked: boolean };
    const by = await adminRef(req);
    const reached = await watch?.reach([t.person.id]);
    try {
      out = await storage.tx(async () => {
        await people.assertNotLastAdministrator(t.person.id);
        const n = await t.store.revokeFor(t.person.id, 'revoked', now());
        return { n, tokenRevoked: await people.revoke(t.person.id, now(), by) };
      });
    } catch (err) {
      if (err instanceof PeopleError) return fail(res, err);
      throw err;
    }
    if (out.n > 0 || out.tokenRevoked) {
      await audit(req, 'revoked_all', `Revoked the certificate and the token of ${t.person.name}`, { person_id: t.person.id });
      if (out.tokenRevoked) await groupAccessRows(req, t.person, 'group_member_removed', 'access revoked');
      if (out.tokenRevoked && reached) await watch?.lostAll(reached);
      if (out.tokenRevoked) opts.onAccessNoticesChanged?.();
      await acts?.onPerson(by, 'access_revoked', { id: t.person.id, name: t.person.name });
    }
    res.json({ ok: true, revoked: out.n, tokenRevoked: out.tokenRevoked });
  }));

  // The public half only: the certificate and the CA, as a person could check or hand on. Never a key (Podium has none).
  router.get('/people/:id/certificate.pem', asyncHandler(async (req, res) => {
    const t = await certTarget(req, res);
    if (!t) return;
    const cert = await t.store.current(t.person.id);
    if (!cert) return void res.status(404).json({ ok: false, error: 'this person has no certificate' });
    res.type('application/x-pem-file').set('Content-Disposition', `attachment; filename="${fileSafe(t.person.name)}-certificate.pem"`).send(`${cert.certPem}${t.issuer.caCerts().join('')}`);
  }));

  // One route for one person or many (#243). All or nothing: a refusal deletes nobody.
  router.post('/people/delete', asyncHandler(async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_BULK || ids.some((i) => !Number.isSafeInteger(i) || i < 1)) {
      return void res.status(400).json({ ok: false, error: `ids must be 1 to ${MAX_BULK} person ids` });
    }
    const sid = readCookie(req, COOKIE);
    const me = sid ? sessions.get(sid)?.personId : null;
    if (me != null && ids.includes(me)) {
      return void res.status(400).json({ ok: false, error: 'You are signed in to Admin as this person, so they cannot be deleted. Nothing was deleted.' });
    }
    try {
      const by = await adminRef(req);
      const reached = await watch?.reach(ids as number[]);
      // The alert is judged before the people go, in the same step: a deleted person's window goes with them, and so do the reads it counts (#1433). A refusal rolls the step back, so it leaves no alert.
      const gone = await storage.tx(async () => {
        if (reached) await watch?.lostAll(reached);
        return people.deleteMany(ids as number[], now(), by);
      });
      if (gone.length === 0) return void res.status(404).json({ ok: false, error: 'unknown person' });
      opts.onGroupNoticesChanged?.();
      opts.onAccessNoticesChanged?.();
      // A deleted person's personal memories are purged now (#1397); the sweep takes any this misses. A project's memories are not theirs.
      for (const p of gone) {
        await audit(req, 'person_deleted', `Deleted ${p.name}`, { person_id: p.id });
        await acts?.onPerson(by, 'person_deleted', { id: p.id, name: p.name });
      }
      // After the audit, and never failing the answer: the people are gone already, and the retention sweep purges any memory this run misses.
      for (const p of gone) await storage.brain?.purgePerson(p.id, now()).catch((e: unknown) => logger.error('brain.purge_person', `podium: purge of a deleted person's memories failed: ${e instanceof Error ? e.message : String(e)}`));
      res.json({ ok: true, removed: gone.length });
    } catch (err) {
      fail(res, err);
    }
  }));

  // ---- memberships, machines and the pickers (#1390) --------------------------------------------

  // Before `/people/:id/...`, so "pick" is never read as an id.
  router.get('/people/pick', asyncHandler(async (req, res) => {
    const groupId = idParam(str(req.query.group) ?? '');
    if (groupId === null) return void res.status(400).json({ ok: false, error: 'group must be a group id' });
    if (!(await people.getGroup(groupId))) return void res.status(404).json({ ok: false, error: 'unknown group' });
    res.json(await people.pickPeople({ q: str(req.query.q), groupId, limit: Number(req.query.limit) }));
  }));

  /** The person a list under them is about, with what Admin says about their groups; otherwise it has already answered. */
  async function membershipTarget(req: Request, res: Response): Promise<PersonMembership | null> {
    const id = idParam(typeof req.params.id === 'string' ? req.params.id : '');
    if (id === null) {
      res.status(400).json({ ok: false, error: 'bad id' });
      return null;
    }
    const person = await people.membershipOf(id);
    if (!person) {
      res.status(404).json({ ok: false, error: 'unknown person' });
      return null;
    }
    return person;
  }

  router.get('/people/:id/groups', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, GROUP_SORTS);
    const person = query && await membershipTarget(req, res);
    if (!query || !person) return;
    res.json({ person, groupsTotal: (await people.allGroups()).length, ...(await people.groupsOfPerson(person.id, query)) });
  }));

  router.get('/people/:id/machines', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, MACHINE_SORTS);
    const person = query && await membershipTarget(req, res);
    if (!query || !person) return;
    res.json({ person, machineCount: (await people.machinesOfPerson(person.id, { pageSize: 1 })).total, ...(await people.machinesOfPerson(person.id, query)) });
  }));

  /** Adds or removes one membership: PUT and DELETE of the same path. The check and the change are one step in the storage. */
  const membership = (op: 'add' | 'remove') => asyncHandler(async (req, res) => {
    const id = idParam(typeof req.params.id === 'string' ? req.params.id : '');
    const groupId = idParam(typeof req.params.groupId === 'string' ? req.params.groupId : '');
    if (id === null || groupId === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    const sid = readCookie(req, COOKIE);
    const me = sid ? sessions.get(sid)?.personId : null;
    // Named before the change: a person who takes themselves out of Administrators is still the one who did it.
    const by = await adminRef(req);
    const reached = await watch?.reach([id]);
    try {
      const out = op === 'add' ? await people.addToGroup(id, groupId, now(), by) : await people.removeFromGroup(id, groupId, now(), by);
      if (!out) return void res.status(404).json({ ok: false, error: 'unknown person or group' });
      if (out.changed) {
        opts.onBrainAccessChanged?.();
        opts.onGroupsChanged?.();
        opts.onGroupNoticesChanged?.();
        const words = op === 'add' ? `${out.personName} added to ${out.groupName}` : `${out.personName} removed from ${out.groupName}`;
        await audit(req, op === 'add' ? 'group_member_added' : 'group_member_removed', words, { person_id: id, group_id: groupId });
        // An Admin who puts themselves in a group is the first way in the alert is for; another Admin putting them in is the second (#1433). The change is on record before the alert's own write, which must not lose its line.
        if (reached) await watch?.settle(reached, { by, via: by.id === id ? 'self' : 'group', group: { id: groupId, name: out.groupName } });
        opts.onAccessNoticesChanged?.();
      }
      // True when the Admin has just removed their own right to be here: the next request is answered "locked".
      const locked = me === id && !(await people.isAdministrator(id));
      res.json({ ok: true, changed: out.changed, locked });
    } catch (err) {
      fail(res, err);
    }
  });
  router.put('/people/:id/groups/:groupId', membership('add'));
  router.delete('/people/:id/groups/:groupId', membership('remove'));

  // ---- groups ---------------------------------------------------------------------------------

  router.get('/groups', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, GROUP_SORTS);
    if (query) res.json(await people.listGroups(query));
  }));

  router.get('/groups/pick', asyncHandler(async (req, res) => {
    const personId = req.query.person === undefined ? undefined : idParam(str(req.query.person) ?? '');
    const have = idList(req.query.have);
    if (personId === null || have === null) return void res.status(400).json({ ok: false, error: 'person must be a person id and have a list of group ids' });
    res.json(await people.pickGroups({ q: str(req.query.q), personId, have, limit: Number(req.query.limit) }));
  }));

  /** The groups the upgrade renamed to the channel format (#1504), for the notice every Admin is shown on Admin > Groups. */
  router.get('/groups/renamed', asyncHandler(async (_req, res) => {
    res.json({ renames: await people.groupRenames() });
  }));

  /** The group a request is about; otherwise it has already answered. */
  async function groupTarget(req: Request, res: Response): Promise<GroupSummary | null> {
    const id = idParam(typeof req.params.id === 'string' ? req.params.id : '');
    if (id === null) {
      res.status(400).json({ ok: false, error: 'bad id' });
      return null;
    }
    const group = await people.groupSummary(id);
    if (!group) {
      res.status(404).json({ ok: false, error: 'unknown group' });
      return null;
    }
    return group;
  }

  router.get('/groups/:id', asyncHandler(async (req, res) => {
    const group = await groupTarget(req, res);
    if (group) res.json(group);
  }));

  router.get('/groups/:id/members', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, MEMBER_SORTS);
    const group = query && await groupTarget(req, res);
    if (!query || !group) return;
    res.json({ group, ...(await people.membersOfGroup(group.id, query)) });
  }));

  router.post('/groups', asyncHandler(async (req, res) => {
    try {
      const g = await people.createGroup(typeof req.body?.name === 'string' ? req.body.name : '', now());
      await audit(req, 'group_created', `Created the group ${g.name}`, { group_id: g.id });
      res.status(201).json({ ok: true, ...g });
    } catch (err) {
      fail(res, err);
    }
  }));

  // The codes of the permanent delete (#1496) are not a rename's, so a rename never meets them and they read as `invalid` here.
  const RENAME_CODES: Partial<Record<PeopleError['code'], string>> = { duplicate: 'name-taken', invalid: 'invalid', not_found: 'not-found', archived: 'archived' };

  /** The people who are in a group now, a revoked person not among them, every page of them. */
  async function currentMembers(groupId: number): Promise<{ id: number; name: string }[]> {
    const out: { id: number; name: string }[] = [];
    for (let page = 1; ; page++) {
      const got = await people.membersOfGroup(groupId, { page, pageSize: MAX_PAGE_SIZE });
      for (const m of got.rows) if (m.revokedAt === null) out.push({ id: m.id, name: m.name });
      if (page * got.pageSize >= got.total) return out;
    }
  }

  /** Renames a group and its channel, which share one id (#1487). The store refuses, changing nothing, with the reason a form shows. */
  router.put('/groups/:id', asyncHandler(async (req, res) => {
    const id = idParam(typeof req.params.id === 'string' ? req.params.id : '');
    if (id === null) return void res.status(400).json({ ok: false, error: 'bad id', code: 'invalid' });
    try {
      const by = await adminRef(req);
      // One step, so the name logged as the old one is the name the group had when it was renamed.
      const done = await storage.tx(async () => {
        const was = (await people.getGroup(id))?.name;
        const group = await people.renameGroup(id, typeof req.body?.name === 'string' ? req.body.name : '', now(), by);
        return { was: was ?? group.name, group, members: await currentMembers(id) };
      });
      // The name it already had: nothing changed, so nothing is logged and no one is told of a rename that did not happen.
      if (done.was === done.group.name) return void res.json({ ok: true, id, name: done.group.name, was: done.was });
      opts.onGroupsChanged?.();
      await audit(req, 'group_renamed', `Renamed the group ${done.was} to ${done.group.name}`, { group_id: id });
      // Everyone in the group is told, in words with who did it (#1078): a record on their Chat overview and a callout in their reporter sessions, never in a model's context.
      for (const p of done.members) await acts?.onPerson(by, 'group_renamed', p, `your group ${done.was} to ${done.group.name}`);
      res.json({ ok: true, id, name: done.group.name, was: done.was });
    } catch (err) {
      // A refusal of the rename carries a code as well as the reason (docs/PATTERNS.md), which a form can show as it stands.
      if (err instanceof PeopleError) return void res.status(err.code === 'duplicate' || err.code === 'archived' ? 409 : err.code === 'not_found' ? 404 : 400).json({ ok: false, error: err.message, code: RENAME_CODES[err.code] ?? 'invalid' });
      fail(res, err);
    }
  }));

  router.delete('/groups/:id', asyncHandler(async (req, res) => {
    const id = idParam(req.params.id);
    if (id === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    try {
      const by = await adminRef(req);
      // The Admins of the group reach its projects now and will not while it is archived (#1433).
      const reached = watch ? await watch.reach(await watch.adminsOf(id)) : undefined;
      // One step, so the name in the entries is the group's even if it is deleted twice at once.
      const gone = await storage.tx(async () => {
        const g = await people.getGroup(id);
        // Deleting a group archives it (#1486): its project assignments stay, by id, hidden from its people while it is archived and back when it is unarchived (DECISIONS 88), so none is removed or recorded here.
        const members = g ? await people.deleteGroup(id, now(), by) : null;
        return g && members ? { name: g.name, members } : null;
      });
      if (!gone) return void res.status(404).json({ ok: false, error: 'unknown group' });
      // The people of the group no longer reach its projects, so what a reporter may read has changed (#1396).
      opts.onBrainAccessChanged?.();
      opts.onGroupsChanged?.();
      opts.onGroupNoticesChanged?.();
      await audit(req, 'group_deleted', `Deleted the group ${gone.name}`, { group_id: id, people: gone.members.length });
      if (reached) await watch?.settle(reached, { by, via: 'group', group: { id, name: gone.name } });
      opts.onAccessNoticesChanged?.();
      res.json({ ok: true, removed: gone.members.length });
    } catch (err) {
      fail(res, err);
    }
  }));

  // ---- archived channels (#1511) --------------------------------------------------------------

  /** The archived group channels: counts, names and times, never a message. Searched by either name, sorted and paged. */
  router.get('/archived-channels', asyncHandler(async (req, res) => {
    const query = listQuery(req, res, ARCHIVED_CHANNEL_SORTS);
    if (!query) return;
    // A request past its seven days is ended before it is listed (#1496).
    await expireDue(deleteDeps, deleteLog(req));
    res.json(await people.listArchivedChannels(query));
  }));

  // The permanent delete of an archived channel (#1496). The logic is in fleet/channelDelete.ts; these routes only gate, map the store's refusals to a status and a code, and tell the consoles.
  const deleteDeps: ChannelDeleteDeps = {
    storage,
    people,
    now,
    changed: (deleted) => {
      if (deleted) opts.onBrainAccessChanged?.();
      opts.onGroupsChanged?.();
      opts.onGroupNoticesChanged?.();
    },
  };
  const deleteLog = (req: Request): DeleteLog => (kind, detail, fields, actor) => audit(req, kind, detail, fields, actor);
  const DELETE_REFUSALS: Partial<Record<PeopleError['code'], [number, string]>> = {
    not_found: [404, 'not-found'], not_archived: [404, 'not-archived'], deleted: [404, 'deleted'],
    already_open: [409, 'already-open'], not_open: [409, 'not-open'], already_answered: [409, 'already-answered'], delete_pending: [409, 'delete-pending'],
    not_requester: [403, 'not-requester'], no_named_admin: [403, 'named-admin'],
  };
  /** Runs one step of a delete for a NAMED Admin: the admin secret is refused, because every approval is a person's own. */
  const deleteStep = (step: (id: number, personId: number, log: DeleteLog) => Promise<unknown>) => asyncHandler(async (req: Request, res: Response) => {
    const id = idParam(typeof req.params.id === 'string' ? req.params.id : '');
    if (id === null) return void res.status(400).json({ ok: false, error: 'bad id', code: 'invalid' });
    const by = await adminRef(req);
    if (by.id === null) return void res.status(403).json({ ok: false, error: 'Sign in with your own name and token: the admin secret cannot ask for or answer a permanent delete', code: 'named-admin' });
    try {
      res.json({ ok: true, ...((await step(id, by.id, deleteLog(req))) as object) });
    } catch (err) {
      if (!(err instanceof PeopleError)) return fail(res, err);
      const [status, code] = DELETE_REFUSALS[err.code] ?? [400, 'invalid'];
      res.status(status).json({ ok: false, error: err.message, code });
    }
  });
  const outcome = (r: ChannelDeleteResult) => ({ state: r.state, approved: r.approved, of: r.of });
  router.post('/archived-channels/:id/delete-request', deleteStep(async (id, who, log) => outcome(await requestDelete(deleteDeps, log, id, who))));
  router.post('/archived-channels/:id/delete-request/approve', deleteStep(async (id, who, log) => outcome(await answerDelete(deleteDeps, log, id, who, 'approve'))));
  router.post('/archived-channels/:id/delete-request/refuse', deleteStep(async (id, who, log) => outcome(await answerDelete(deleteDeps, log, id, who, 'refuse'))));
  router.post('/archived-channels/:id/delete-request/cancel', deleteStep(async (id, who, log) => {
    await cancelDelete(deleteDeps, log, id, who);
    return {};
  }));

  /** Unarchives a group channel under its own id, after the Admin confirmed. Refused, changing nothing, while its original name is used by another group or channel. */
  router.post('/archived-channels/:id/unarchive', asyncHandler(async (req, res) => {
    const id = idParam(typeof req.params.id === 'string' ? req.params.id : '');
    if (id === null) return void res.status(400).json({ ok: false, error: 'bad id', code: 'invalid' });
    try {
      const by = await adminRef(req);
      await expireDue(deleteDeps, deleteLog(req)); // a lapsed request must not block the unarchive (#1496)
      // The Admins reach the projects of the group again once it is back, which is a way in for each of them who is in it (#1433). Its people cannot be read while it is archived, so every Admin is looked at.
      const reached = watch ? await watch.reach(await watch.allAdmins()) : undefined;
      const back = await storage.tx(() => people.unarchiveGroup(id, now(), by));
      if (!back) return void res.status(404).json({ ok: false, error: 'That channel is not archived', code: 'not-found' });
      // The people of the group reach its projects again (#1396), open consoles read the groups again, and the notice stored with the unarchive is sent to every Admin and every member, in the console and in their reporter (#1488).
      opts.onBrainAccessChanged?.();
      opts.onGroupsChanged?.();
      opts.onGroupNoticesChanged?.();
      await audit(req, 'channel_unarchived', `Unarchived the channel ${back.name}`, { group_id: id });
      if (reached) await watch?.settle(reached, { by, via: 'unarchive', group: { id, name: back.name } });
      opts.onAccessNoticesChanged?.();
      res.json({ ok: true, id, name: back.name });
    } catch (err) {
      if (err instanceof PeopleError) return void res.status(err.code === 'duplicate' || err.code === 'delete_pending' ? 409 : 400).json({ ok: false, error: err.message, code: err.code === 'delete_pending' ? 'delete-pending' : (RENAME_CODES[err.code] ?? 'invalid') });
      fail(res, err);
    }
  }));

  if (opts.projects) mountProjectRoutes({ router, projects: opts.projects, people: opts.people, now, audit, adminRef: (r) => adminRef(r), listQuery, idParam, fail, onBrainAccessChanged: opts.onBrainAccessChanged, onAccessNoticesChanged: opts.onAccessNoticesChanged, onAsksEnded: opts.onAsksEnded, watch, accessAlerts: storage.accessAlerts });

  if (opts.projects && opts.brainAdmin) mountMemoryAdminRoutes({ router, brain: opts.brainAdmin, store: storage.brain, people: opts.people, projects: opts.projects, now, audit, adminRef: (r) => adminRef(r), logger });

  // ---- reporters (#142) -----------------------------------------------------------------------

  const reporterKey = (v: string): string | null => (v.length >= 1 && v.length <= 150 ? v : null);
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

  // What the server and its reporters are running (#862). Read-only, and it carries no token, address or machine name.
  router.get('/about', asyncHandler(async (_req, res) => {
    if (!reporters || !storage.fleet) return void res.status(404).json({ ok: false, error: 'not available' });
    res.json(await buildAbout({ fleet: storage.fleet, reporters, now: now(), env: process.env, uptimeMs: process.uptime() * 1000 }));
  }));

  router.get('/reporters', asyncHandler(async (req, res) => {
    if (!reporters) return void res.status(404).json({ ok: false, error: 'not available' });
    const dir = Number(req.query.dir);
    res.json({
      ...(await reporters.list({ ...paging(req), q: str(req.query.q), state: str(req.query.state), sort: str(req.query.sort), admin: req.query.admin === '1', dir: Number.isFinite(dir) && dir !== 0 ? dir : undefined }, now())),
      serverTime: now(),
    });
  }));

  // Bulk removal and ignore rules (issue #167). These come before `/reporters/:key`, which would take "ignores" for a key.
  const MAX_BULK = 500;
  /** Who owns each of these reporters and what it is called, read before they go. A reporter on the admin secret has no person to tell. */
  const reporterOwners = async (keys: string[]): Promise<{ who: string; whoId: number | null; name: string }[]> => {
    if (!acts) return [];
    const out: { who: string; whoId: number | null; name: string }[] = [];
    for (const k of keys) {
      const d = await reporters?.get(k, now(), { page: 1, pageSize: 1 });
      if (d && !d.adminSecret && d.who) out.push({ who: d.who, whoId: d.whoId, name: d.name });
    }
    return out;
  };
  const tellReporterOwners = async (req: Request, owners: { who: string; whoId: number | null; name: string }[]): Promise<void> => {
    if (!acts || owners.length === 0) return;
    const by = await adminRef(req);
    // One record and one callout for each person, however many of their reporters went (#1078).
    const byWho = new Map<number, { who: string; names: string[] }>();
    for (const o of owners) if (o.whoId !== null) byWho.set(o.whoId, { who: o.who, names: [...(byWho.get(o.whoId)?.names ?? []), o.name] });
    for (const [id, { who, names }] of byWho) await acts.onPerson(by, 'reporter_removed', { id, name: who }, names.length === 1 ? `your reporter ${names[0]}` : `${names.length} of your reporters`);
  };
  const plural = (n: number) => `${n} reporter${n === 1 ? '' : 's'}`;

  router.post('/reporters/remove', asyncHandler(async (req, res) => {
    if (!reporters) return void res.status(404).json({ ok: false, error: 'not available' });
    const { keys, state, match } = (req.body ?? {}) as { keys?: unknown; state?: unknown; match?: unknown };
    let removed: number;
    let owners: { who: string; whoId: number | null; name: string }[] = [];
    if (match !== undefined) {
      // Every reporter a filter holds, which can be more than one page: what "select all that match" asks for.
      const m = match as { q?: unknown; state?: unknown; admin?: unknown };
      if (!m || typeof m !== 'object' || Array.isArray(m)) return void res.status(400).json({ ok: false, error: 'match must be a filter' });
      if (m.state !== undefined && m.state !== '' && !REPORTER_STATES.includes(m.state as ReporterState)) return void res.status(400).json({ ok: false, error: 'match.state is not a reporter state' });
      // The filter and the removal are one step, so a reporter that has stopped matching by then is not taken.
      removed = await storage.tx(async () => {
        const found = await reporters.keys({ q: str(m.q), state: str(m.state), admin: m.admin === true }, now());
        owners = await reporterOwners(found);
        return reporters.removeMany(found);
      });
    } else if (Array.isArray(keys)) {
      if (keys.length < 1 || keys.length > MAX_BULK || keys.some((k) => typeof k !== 'string' || reporterKey(k) === null)) {
        return void res.status(400).json({ ok: false, error: `keys must be 1 to ${MAX_BULK} reporter keys` });
      }
      owners = await reporterOwners(keys as string[]);
      removed = await reporters.removeMany(keys as string[]);
    } else if (typeof state === 'string' && REPORTER_STATES.includes(state as ReporterState)) {
      owners = await reporterOwners(await reporters.keys({ state }, now()));
      removed = await reporters.removeState(state as ReporterState, now());
    } else {
      return void res.status(400).json({ ok: false, error: 'give keys, a state or a match' });
    }
    await audit(req, 'reporter_removed', `Removed ${plural(removed)} from the list`, { count: removed });
    await tellReporterOwners(req, owners);
    res.json({ ok: true, removed });
  }));

  router.get('/reporters/ignores', asyncHandler(async (_req, res) => {
    if (!reporters) return void res.status(404).json({ ok: false, error: 'not available' });
    res.json({ rules: await reporters.listIgnores() });
  }));

  router.post('/reporters/ignores', asyncHandler(async (req, res) => {
    if (!reporters) return void res.status(404).json({ ok: false, error: 'not available' });
    const { kind, pattern } = (req.body ?? {}) as { kind?: unknown; pattern?: unknown };
    if (typeof kind !== 'string' || typeof pattern !== 'string') return void res.status(400).json({ ok: false, error: 'give a kind and a pattern' });
    // Not every database stores a NUL byte in text, so a pattern with one is refused for all of them.
    if (pattern.includes('\u0000')) return void res.status(400).json({ ok: false, error: 'a pattern cannot contain a NUL character' });
    try {
      // `removed` is the drop in the list across the add, so the count and the add are one step: another change must not land between.
      const { rule, removed } = await storage.tx(async () => {
        const before = (await reporters.list({}, now())).counts.all;
        const added = await reporters.addIgnore(kind as IgnoreKind, pattern, now());
        return { rule: added, removed: before - (await reporters.list({}, now())).counts.all };
      });
      await audit(req, 'reporter_ignore_added', `Ignoring reporters whose ${rule.kind} matches ${rule.pattern}; ${plural(removed)} removed from the list`, { rule: rule.id });
      res.json({ ok: true, rule, removed });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }));

  router.delete('/reporters/ignores/:id', asyncHandler(async (req, res) => {
    if (!reporters) return void res.status(404).json({ ok: false, error: 'not available' });
    const id = Number(req.params.id);
    const rule = Number.isInteger(id) ? (await reporters.listIgnores()).find((r) => r.id === id) : undefined;
    if (!rule || !await reporters.removeIgnore(id)) return void res.status(404).json({ ok: false, error: 'unknown rule' });
    await audit(req, 'reporter_ignore_removed', `Stopped ignoring reporters whose ${rule.kind} matches ${rule.pattern}`, { rule: id });
    res.json({ ok: true });
  }));

  router.get('/reporters/:key', asyncHandler(async (req, res) => {
    if (!reporters) return void res.status(404).json({ ok: false, error: 'not available' });
    const key = reporterKey(req.params.key);
    if (key === null) return void res.status(400).json({ ok: false, error: 'bad key' });
    const d = await reporters.get(key, now(), paging(req));
    if (!d) return void res.status(404).json({ ok: false, error: 'unknown reporter' });
    res.json({ ...d, serverTime: now() });
  }));

  // Orchestrator messaging on Admin > Reporters > a reporter (#347). A change is a proposal the owner must accept;
  // Pause all links and a removal apply at once. Each is logged through the messaging trail, with this Admin as actor.
  const peerActor = async (req: Request): Promise<Actor> => ({ name: (await actorOf(req)) ?? ADMIN_SECRET_ACTOR, admin: true });
  const peerFail = (res: Response, out: Refusal) => res.status(out.status).json({ ok: false, error: out.error });
  const withPeerSource = <T>(req: Request, fn: () => T): T => (peers ? peers.withSource(sourceOf(req), fn) : fn());

  // An Admin's stop on a person's links is told to the person in their reporter session (`opts.stopOwed`) and written to the Admin log, with who and whose and
  // never any text (#1077). `what` gives the words after the Admin's name, for the person ("your reporter") or the log ("Ed's reporter"). The stop is already
  // done, so a failure to tell is logged, not raised, and the Admin log line still records how many sessions were told.
  const linkStopTold = async (req: Request, actor: Actor, ref: { owner: string | null; ownerId: number | null; machine: string }, what: (whose: string) => string, kind: AdminStopKindName, auditKind: string): Promise<void> => {
    let told = 0;
    try {
      told = ref.ownerId !== null && opts.stopOwed ? await opts.stopOwed({ name: actor.name, id: (await adminRef(req)).id }, ref.ownerId, kind, what('your')) : 0;
    } catch (err) {
      opts.logger?.warn('admin.link_stop_not_told', `podium: an Admin's link stop could not be told to the person: ${(err as Error).message}`, { reporter: ref.machine });
    }
    await audit(req, auditKind, `${actor.name} ${what(`${ref.owner ?? 'the person'}'s`)}`, { reporter: ref.machine, told });
  };

  // The list holds no words (#1389): a held message's text and an agent's reason are read one request at a time, below, and the person is told. `own` says the
  // reporter is the signed-in Administrator's own, by `people.id`, so their words are shown with no read recorded. `viewer` is the name a read would be told under, so
  // the confirmation shows the Admin the sentence the person will get.
  router.get('/reporters/:key/peers', asyncHandler(async (req, res) => {
    const view = peers ? await peers.adminView(req.params.key, paging(req)) : null;
    if (!view) return void res.status(404).json({ ok: false, error: 'unknown reporter' });
    const { id } = await adminRef(req);
    res.json({ ...view, own: id !== null && id === view.reporter.ownerId, viewer: (await peerActor(req)).name });
  }));

  /** The open request of this reporter's owner whose words are asked for, or null after answering why they are not given. Nothing is recorded by a refusal. */
  const readableRequest = async (req: Request<NamedParams>, res: Response) => {
    const no = (status: number, error: string): null => {
      res.status(status).json({ ok: false, error });
      return null;
    };
    if (!peers) return no(404, 'not available');
    if (!peers.flagOn()) return no(403, 'orchestrator messaging is off');
    const ref = await peers.reporters.get(req.params.key!);
    if (!ref) return no(404, 'unknown reporter');
    const r = await peers.requestWords(req.params.requestId!);
    if (!r || r.ownerId === null || r.ownerId !== ref.ownerId) return no(404, 'no such request');
    // A person's message to an agent holds two people's content, and is read in Chat only (#1051).
    if (r.fromPerson) return no(403, CHAT_ONLY);
    if (r.closed) return no(410, 'that request is no longer waiting');
    if (r.text === null) return no(409, 'that request has no words to read');
    // Messaging may have been switched off while the request was being looked up.
    if (!peers.flagOn()) return no(403, 'orchestrator messaging is off');
    return { ...r, ownerId: r.ownerId, text: r.text };
  };

  /** The Admin as a read's record names them: `Admin secret` for the secret, which is no person and so is never the owner. */
  const requestViewer = async (req: Request) => {
    const { name } = await peerActor(req);
    return { name, actor: name, admin: true, personId: (await adminRef(req)).id };
  };

  // The words of one request (#1389): recorded, and the person told in the console and in their reporter sessions, before they are answered. Every call is a read of
  // its own. With no way to record it, nothing is read. The words are in this answer and nowhere else: no record, log line or error holds them.
  router.post('/reporters/:key/peers/requests/:requestId/read', asyncHandler(async (req, res) => {
    const r = await readableRequest(req, res);
    if (!r) return;
    const viewer = await requestViewer(req);
    const kind = r.kind === 'message' ? 'message' : 'access';
    const answer = { ok: true, requestId: r.id, kind, text: r.text };
    if (viewer.personId !== null && viewer.personId === r.ownerId) return void res.json({ ...answer, own: true });
    const cannot = () => void res.status(503).json({ ok: false, error: 'the request cannot be read here: the read cannot be recorded' });
    if (!opts.requestReads) return cannot();
    const from = r.from.name ?? r.from.machine;
    const subject: RequestSubject = r.kind === 'message'
      ? { what: 'message', from, to: r.to.name ?? r.to.machine, sessions: [r.fromSessionId!, r.toSessionId!] }
      // A right to send is asked for as `send` and stored as `ask` (send with approval) by the owner's default: both are "send to".
      : { what: 'reason', from, to: r.to.machine, level: r.level === 'see' ? 'see' : 'send' };
    let told: number;
    try {
      told = await opts.requestReads.note(viewer, r.ownerId, r.id, subject);
    } catch (err) {
      logger.warn('admin.request_read_not_recorded', `podium: an Admin's read of a request could not be recorded: ${(err as Error).message}`, { reason: (err as Error).message });
      return cannot();
    }
    const owner = (await people.getPerson(r.ownerId))?.name ?? r.owner;
    const what = r.kind === 'message' ? `read a held message of ${owner}` : `read the reason of ${from}'s access request to ${owner}`;
    const reached = told === 0 ? '0 sessions: it waits up to 90 days' : `${told} ${told === 1 ? 'session' : 'sessions'}`;
    await audit(req, 'peer_request_read', `${viewer.name} ${what} (${owner} told, ${reached})`, { reporter: req.params.key, owner_id: r.ownerId, told });
    res.json({ ...answer, own: false });
  }));

  // The open words say they are still being read, every 15 seconds, so the person keeps seeing it. It only keeps the latest confirmed read live: it records no new one,
  // answers no words, and is not Admin activity, so Admin still locks (the gate above).
  router.post('/reporters/:key/peers/requests/:requestId/reading', asyncHandler(async (req, res) => {
    const r = await readableRequest(req, res);
    if (!r) return;
    const viewer = await requestViewer(req);
    if (viewer.personId !== null && viewer.personId === r.ownerId) return void res.json({ ok: true });
    if (!opts.requestReads || !(await opts.requestReads.ping(viewer, r.ownerId, r.id))) return void res.status(409).json({ ok: false, error: 'that read has ended' });
    res.json({ ok: true });
  }));

  router.post('/reporters/:key/peers/propose', asyncHandler(async (req, res) => {
    if (!peers) return void res.status(404).json({ ok: false, error: 'not available' });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const from = typeof b.from === 'string' ? b.from : req.params.key;
    if (typeof b.to !== 'string' || !(PEER_LEVELS as readonly unknown[]).includes(b.level)) return void res.status(400).json({ ok: false, error: 'to must be a reporter key, level one of none, see, ask, send' });
    if (from !== req.params.key && b.to !== req.params.key) return void res.status(400).json({ ok: false, error: 'a proposal on this page must involve this reporter' });
    const actor = await peerActor(req);
    const out = await withPeerSource(req, () => peers.rights.propose(from, b.to as string, b.level as PeerLevel, actor));
    if (!out.ok) return void peerFail(res, out);
    res.status(202).json({ ok: true, requestId: out.request.id });
  }));

  router.put('/reporters/:key/peers/pause', asyncHandler(async (req, res) => {
    if (!peers) return void res.status(404).json({ ok: false, error: 'not available' });
    const paused = (req.body as { paused?: unknown } | undefined)?.paused;
    if (typeof paused !== 'boolean') return void res.status(400).json({ ok: false, error: 'paused must be true or false' });
    const actor = await peerActor(req);
    const mine = (await peers.adminView(req.params.key))?.reporter;
    const out = await withPeerSource(req, () => peers.rights.pauseReporter(req.params.key, paused, actor));
    if (!out.ok) return void peerFail(res, out);
    // The person is told once for the whole bulk change, in the session and in the Admin log, by the Admin's name (#1077).
    if (mine) await linkStopTold(req, actor, mine, (whose) => `${paused ? 'paused' : 'resumed'} all messaging links of ${whose} reporter ${mine.machine}`, paused ? 'links_paused' : 'links_resumed', paused ? 'peer_links_paused' : 'peer_links_resumed');
    res.json(out);
  }));

  router.delete('/reporters/:key/peers/:other', asyncHandler(async (req, res) => {
    if (!peers) return void res.status(404).json({ ok: false, error: 'not available' });
    const actor = await peerActor(req);
    const [a, b] = [(await peers.adminView(req.params.key))?.reporter, (await peers.adminView(req.params.other))?.reporter];
    const out = await withPeerSource(req, () => peers.removeLink(null, req.params.key, req.params.other, actor));
    if (!out.ok) return void peerFail(res, out);
    if (a) await linkStopTold(req, actor, a, (whose) => `removed the messaging link between ${whose} reporters ${a.machine} and ${b?.machine ?? 'another of theirs'}`, 'link_removed', 'peer_link_removed');
    res.json(out);
  }));

  router.get('/peers/conversations', asyncHandler(async (req, res) => {
    if (!peers) return void res.status(404).json({ ok: false, error: 'not available' });
    // As the browser's read (SPEC 7.1): `live` is the default.
    const range = rangeOf(req.query.range, now());
    if (!range) return void res.status(400).json({ ok: false, error: 'range must be live, 24h or 30d' });
    res.json({ conversations: await peers.messages.conversations(range) });
  }));

  router.get('/peers/conversations/:a/:b', asyncHandler(async (req, res) => {
    if (!peers) return void res.status(404).json({ ok: false, error: 'not available' });
    // With messaging off Chat is gone from the person's console, so a read could not be shown to them there: it is refused, as the browser's read of the same conversation is (#1458).
    if (!peers.flagOn()) return void res.status(403).json({ ok: false, error: 'orchestrator messaging is off' });
    const rows = await peers.messages.conversation(req.params.a, req.params.b);
    if (!rows.length) return void res.status(404).json({ ok: false, error: 'no such conversation' });
    // A person's Chat is read in Chat, where it is recorded and its people are told (#1051).
    if (isPersonChat(rows)) return void res.status(403).json({ ok: false, error: CHAT_ONLY });
    // The read is recorded before the text is answered, and the owner is told in the console and in podium-reporter (#1072). With no way to record it, nothing is read.
    if (!opts.noteConversationRead) return void res.status(503).json({ ok: false, error: 'conversations cannot be read here: the read cannot be recorded' });
    const actor = await peerActor(req);
    // An Administrator is a person (personId set): reading the conversation of their own agents is not noticed. The admin secret has no person.
    const sid = readCookie(req, COOKIE);
    const personId = (sid ? sessions.get(sid)?.personId : null) ?? null;
    if (!await opts.noteConversationRead({ name: actor.name, actor: actor.name, admin: true, personId }, req.params.a, req.params.b)) return void res.status(404).json({ ok: false, error: 'no such conversation' });
    res.json({ messages: rows.map(messageView) });
  }));

  router.delete('/reporters/:key', asyncHandler(async (req, res) => {
    if (!reporters) return void res.status(404).json({ ok: false, error: 'not available' });
    const key = reporterKey(req.params.key);
    if (key === null) return void res.status(400).json({ ok: false, error: 'bad key' });
    const d = await reporters.get(key, now());
    if (!d || !await reporters.remove(key)) return void res.status(404).json({ ok: false, error: 'unknown reporter' });
    await audit(req, 'reporter_removed', `Removed the reporter ${d.name} from the list`, { reporter: key });
    await tellReporterOwners(req, [{ who: d.who, whoId: d.whoId, name: d.name }]);
    res.json({ ok: true });
  }));

  // ---- settings and log -----------------------------------------------------------------------

  const history = opts.activityHistory;
  const activityState = async (h: NonNullable<typeof history>): Promise<ActivityHistoryState> => ({ settings: h.settings.get(), totals: await h.history.totals(), lastPurge: h.history.lastPurge, authOn: opts.secret !== null });

  const rec = opts.recordings;
  const acts = opts.adminActs;
  const recordingState = async (r: NonNullable<typeof rec>) => ({ settings: r.settings.get(), totals: await r.service.totals(), authOn: opts.secret !== null });

  const featureList = () => FEATURES.map(({ defaultOn, ...f }) => ({ ...f, on: features ? features.featureOn(f.id) : defaultOn }));
  const noticeList = () => NOTICES.map((n) => ({ ...n, on: wall ? wall.noticeOn(n.id) : true }));

  router.get('/settings', asyncHandler(async (_req, res) => {
    res.json({
      features: featureList(),
      notices: noticeList(),
      showBackgroundSessions: wall?.showBackgroundSessions() ?? false,
      cardTitleMachine: wall?.cardTitleMachine() ?? false,
      modelPrices: prices?.view() ?? { asOf: PRICES_AS_OF, models: [] },
      forgetReporters: (await reporters?.forgetSetting()) ?? { enabled: false, days: 30 },
      ...(peers ? { peerMessaging: await peers.settings.get() } : {}),
      ...(chat ? { chat: await chat.get() } : {}),
      ...(history ? { activityHistory: await activityState(history) } : {}),
      ...(rec ? { recording: await recordingState(rec) } : {}),
      ...(storage.brain ? { brainWeights: await storage.brain.weightSettings() } : {}),
    });
  }));

  // One setting per call: showBackgroundSessions, cardTitleMachine, features ({ id: boolean }), notices ({ id: boolean }),
  // modelPrice ({ key, std, long? }: one model's prices) or resetModelPrice (a key).
  router.put('/settings', asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    if ('forgetReporters' in body) {
      const f = body.forgetReporters;
      const okShape = f && typeof f === 'object' && !Array.isArray(f) && ('enabled' in f || 'days' in f) && (f.enabled === undefined || typeof f.enabled === 'boolean');
      if (!reporters || !okShape) return void res.status(400).json({ ok: false, error: 'forgetReporters must give enabled (true or false) and/or days' });
      // The change and the read-back are one step, so the answer and the entry show this change and not a later one.
      let now_: ForgetSetting;
      try {
        now_ = await storage.tx(async () => {
          await reporters.setForgetSetting({ enabled: f.enabled, days: f.days });
          return reporters.forgetSetting();
        });
      } catch (err) {
        return void res.status(400).json({ ok: false, error: (err as Error).message });
      }
      await audit(req, 'reporters_forget_changed', now_.enabled ? `Forgetting reporters not heard from for ${now_.days} days turned on` : 'Forgetting reporters by age turned off', { on: now_.enabled, days: now_.days });
      return void res.json({ ok: true, forgetReporters: now_ });
    }
    if ('peerMessaging' in body) {
      const p = body.peerMessaging;
      if (!peers || !p || typeof p !== 'object' || Array.isArray(p)) return void res.status(400).json({ ok: false, error: 'peerMessaging must give roundTrips, perMinute, maxChars and/or retainDays' });
      const out = await peers.settings.set(p);
      if (!out.ok) return void res.status(400).json({ ok: false, error: out.error });
      const v = out.settings;
      await audit(req, 'peer_limits_changed', `Orchestrator messaging limits: ${v.roundTrips} round trips, ${v.perMinute} a minute, ${v.maxChars} characters, kept ${v.retainDays} days`, { ...v });
      return void res.json({ ok: true, peerMessaging: v });
    }
    if ('chat' in body) {
      const p = body.chat;
      if (!chat || !p || typeof p !== 'object' || Array.isArray(p)) return void res.status(400).json({ ok: false, error: 'chat must give retainDays, graceHours, maxChars and/or perMinute' });
      const out = await chat.set(p);
      if (!out.ok) return void res.status(400).json({ ok: false, error: out.error });
      const v = out.settings;
      await audit(req, 'chat_settings_changed', `Chat limits: kept ${v.retainDays} days, hidden conversations kept ${v.graceHours} hours, ${v.maxChars} characters, ${v.perMinute} posts a minute`, { ...v });
      return void res.json({ ok: true, chat: v });
    }
    if ('activityHistory' in body) {
      const p = body.activityHistory;
      if (!history || !p || typeof p !== 'object' || Array.isArray(p)) return void res.status(400).json({ ok: false, error: 'activityHistory must give policy, n, unit and capGb' });
      const out = await history.settings.set(p);
      if (!out.ok) return void res.status(400).json({ ok: false, error: out.error });
      await audit(req, ACTIVITY_LOG_KINDS.changed, `Activity history set to ${policyWords(out.settings)}, ${capWords(out.settings)}`, { ...out.settings });
      opts.onActivityHistoryChanged?.();
      return void res.json({ ok: true, activityHistory: await activityState(history) });
    }
    // The brain's weight: what a use, a vote and a flag add, the cap on uses and the half-life (#1400, SPEC 13.4). A change applies from then on, and a new half-life fades what is stored in bounded batches.
    if ('brainWeights' in body) {
      const p = body.brainWeights;
      if (!storage.brain || !p || typeof p !== 'object' || Array.isArray(p)) return void res.status(400).json({ ok: false, error: 'brainWeights must give the amounts to change' });
      const out = await storage.brain.setWeightSettings(p as Record<string, unknown>, now());
      if (!out.ok) return void res.status(400).json({ ok: false, error: out.error });
      const changed = (Object.keys(out.settings) as (keyof typeof out.settings)[]).filter((k) => out.settings[k] !== out.before[k]);
      await audit(req, 'brain_weights_changed', `Brain weight settings changed: ${changed.length > 0 ? changed.map((k) => `${k} ${out.before[k]} to ${out.settings[k]}`).join(', ') : 'none'}`, { changed: changed.join(',') });
      return void res.json({ ok: true, brainWeights: out.settings, more: out.more });
    }
    if ('recording' in body) {
      const p = body.recording;
      if (!rec || !p || typeof p !== 'object' || Array.isArray(p)) return void res.status(400).json({ ok: false, error: 'recording must give keepHours, budgetMb and/or sessionMb' });
      const out = await rec.settings.set(p);
      if (!out.ok) return void res.status(400).json({ ok: false, error: out.error });
      const { before: b, settings: a } = out;
      await audit(req, 'recording_settings_changed', `Session recording limits: kept ${b.keepHours} to ${a.keepHours} hours, disk budget ${b.budgetMb} to ${a.budgetMb} MB, one session ${b.sessionMb} to ${a.sessionMb} MB`, {
        keep_hours_before: b.keepHours,
        keep_hours: a.keepHours,
        budget_mb_before: b.budgetMb,
        budget_mb: a.budgetMb,
        session_mb_before: b.sessionMb,
        session_mb: a.sessionMb,
      });
      return void res.json({ ok: true, recording: await recordingState(rec) });
    }
    if ('showBackgroundSessions' in body) {
      const v = body.showBackgroundSessions;
      if (typeof v !== 'boolean' || !wall) return void res.status(400).json({ ok: false, error: 'showBackgroundSessions must be true or false' });
      await wall.setShowBackgroundSessions(v);
      await audit(req, 'wall_background_changed', `Background sessions ${v ? 'shown' : 'hidden'} on the wall`, { on: v });
      return void res.json({ ok: true, showBackgroundSessions: v });
    }
    if ('cardTitleMachine' in body) {
      const v = body.cardTitleMachine;
      if (typeof v !== 'boolean' || !wall) return void res.status(400).json({ ok: false, error: 'cardTitleMachine must be true or false' });
      await wall.setCardTitleMachine(v);
      await audit(req, 'wall_card_title_changed', `Cards ${v ? 'titled with the machine and the session' : 'titled with the session name alone'}`, { on: v });
      return void res.json({ ok: true, cardTitleMachine: v });
    }
    if ('features' in body) {
      const f = body.features;
      const ids = f && typeof f === 'object' && !Array.isArray(f) ? Object.keys(f) : [];
      if (!features || ids.length === 0 || ids.some((id) => !isFeatureId(id) || typeof f[id] !== 'boolean')) {
        return void res.status(400).json({ ok: false, error: 'features must map known feature ids to true or false' });
      }
      for (const id of ids) {
        const changed = await features.turn(id, f[id]);
        await audit(req, 'feature_changed', `Feature ${id} turned ${f[id] ? 'on' : 'off'}`, { setting: id, on: f[id] });
        if (id === RESPOND && f[id] && changed) opts.onRespondOn?.(); // after the audit row, so a failing warning cannot lose it
      }
      return void res.json({ ok: true, features: featureList() });
    }
    if ('notices' in body) {
      const n = body.notices;
      const ids = n && typeof n === 'object' && !Array.isArray(n) ? Object.keys(n) : [];
      if (!wall || ids.length === 0 || ids.some((id) => !isNoticeId(id) || typeof n[id] !== 'boolean')) {
        return void res.status(400).json({ ok: false, error: 'notices must map known notice ids to true or false' });
      }
      for (const id of ids) {
        await wall.setNotice(id, n[id]);
        await audit(req, 'wall_notice_changed', `Wall notice ${id} turned ${n[id] ? 'on' : 'off'}`, { setting: id, on: n[id] });
      }
      return void res.json({ ok: true, notices: noticeList() });
    }
    if ('modelPrice' in body) {
      const m = body.modelPrice;
      if (!prices || !m || typeof m !== 'object' || typeof m.key !== 'string') {
        return void res.status(400).json({ ok: false, error: 'modelPrice must name a model and give its prices' });
      }
      const before = JSON.stringify(prices.overrides());
      const err = await prices.set(m.key, { std: m.std, ...(m.long === undefined || m.long === null ? {} : { long: m.long }) });
      if (err) return void res.status(400).json({ ok: false, error: err });
      // Saving the values a row already has changes nothing, so it is not logged as a change.
      if (JSON.stringify(prices.overrides()) === before) return void res.json({ ok: true, modelPrices: prices.view() });
      const k = m.key.trim().toLowerCase();
      const p = m.std as PriceSet;
      await audit(
        req,
        'model_price_changed',
        `Set the price of ${k} per million tokens: input ${p.input}, output ${p.output}, cache read ${p.cacheRead}, cache write ${p.cacheWrite}, 1-hour cache write ${p.cacheWrite1h}` +
          (m.long ? ` (prompts over 100,000 tokens: input ${m.long.input}, output ${m.long.output})` : ''),
        { model: k },
      );
      return void res.json({ ok: true, modelPrices: prices.view() });
    }
    if ('resetModelPrice' in body) {
      const k = body.resetModelPrice;
      if (!prices || typeof k !== 'string' || !k.trim()) return void res.status(400).json({ ok: false, error: 'resetModelPrice must name a model' });
      const had = JSON.stringify(prices.overrides());
      await prices.reset(k);
      if (JSON.stringify(prices.overrides()) === had) return void res.json({ ok: true, modelPrices: prices.view() });
      await audit(req, 'model_price_reset', `Reset the price of ${k.trim().toLowerCase()} to the built-in value`, { model: k.trim().toLowerCase() });
      return void res.json({ ok: true, modelPrices: prices.view() });
    }
    res.status(400).json({ ok: false, error: 'no known setting in the request' });
  }));

  // ---- Activity history (#432) ----------------------------------------------------------------

  // The store's heavy calls are async (they work in chunks). Express 4 does not catch a rejected promise, so a failure answers here.
  const storeFailed = (res: Response) => () => void res.status(500).json({ ok: false, error: 'could not reach the stored activity' });

  router.post('/activity-history/preview', (req, res) => {
    if (!history) return void res.status(404).json({ ok: false, error: 'not available' });
    const s = parseSettings((req.body as { settings?: unknown } | undefined)?.settings, opts.secret !== null);
    if (!s.ok) return void res.status(400).json({ ok: false, error: s.error });
    history.history.preview(s.value).then((out) => void res.json(out), storeFailed(res));
  });

  router.get('/stored-activity', asyncHandler(async (req, res) => {
    const q = req.query as Record<string, unknown>;
    const paging = parsePaging(q);
    if (!paging.ok) return void res.status(400).json({ ok: false, error: paging.error });
    const filter = parseFilter(q);
    if (!filter.ok) return void res.status(400).json({ ok: false, error: filter.error });
    // Source = Recordings (#353): the same page over the recordings, in the same file.
    if (filter.value.source === 'recordings') {
      if (!rec) return void res.status(404).json({ ok: false, error: 'not available' });
      const out = await rec.service.listStored(filter.value, paging.value.page, paging.value.pageSize);
      return void res.json({ ...out, totals: { ...out.totals, fileBytes: (await history?.history.totals())?.fileBytes ?? 0 } });
    }
    if (!history) return void res.status(404).json({ ok: false, error: 'not available' });
    history.history.list(filter.value, paging.value.page, paging.value.pageSize).then((out) => void res.json(out), storeFailed(res));
  }));

  const how = (b: StoredDeleteBody) => ('ids' in b ? 'ticked sessions' : 'match' in b ? 'a filter' : 'everything');
  const deletedWords = (r: StoredDeleteResult, b: StoredDeleteBody) => `Deleted ${countWords(r.entries, 'entry', 'entries')} (${sizeText(r.bytes)}) from ${countWords(r.sessions, 'session', 'sessions')}, chosen: ${how(b)}`;

  /** A recording removed by the Admin, written to the Admin log with the Admin as the one who did it and never any text. */
  const recordingDeleted = (req: Request, g: { sessionId: string; name: string; entries: number; bytes: number }) =>
    audit(req, 'recording_deleted', `Deleted the recording of ${g.name} (${shortId(g.sessionId)}): ${countWords(g.entries, 'entry', 'entries')}, ${sizeText(g.bytes)}`, { session_id: g.sessionId, entries: g.entries, bytes: g.bytes });
  /** Who the mark of a recording the Admin stopped names: the administrator, or `Admin` for the admin secret. */
  const adminName = async (req: Request): Promise<string> => {
    const who = await actorOf(req);
    return who === null || who === ADMIN_SECRET_ACTOR ? 'Admin' : who;
  };

  /** The Admin as an act's record names them: the name shown, and the Admin's `people.id` (null for the admin secret), so the person told is never the Admin by a same name (#1284). */
  const adminRef = async (req: Request): Promise<{ name: string; id: number | null }> => {
    const sid = readCookie(req, COOKIE);
    return { name: await adminName(req), id: (sid ? sessions.get(sid)?.personId : null) ?? null };
  };

  /** The sessions a stored-activity delete reaches: the ticked ones, or every session a filter (or everything) holds, a page at a time. */
  const storedSessionsOf = async (h: NonNullable<typeof history>['history'], body: StoredDeleteBody): Promise<string[]> => {
    if ('ids' in body) return body.ids;
    const filter = 'match' in body ? body.match : ({} as StoredFilter);
    const out: string[] = [];
    for (let page = 1; ; page++) {
      const got = await h.list(filter, page, 200);
      out.push(...got.rows.map((r) => r.sessionId));
      if (page * 200 >= got.match.sessions) return out;
    }
  };

  router.post(STORED_DELETE, jsonBody({ limit: '64kb' }), asyncHandler(async (req, res) => {
    const body = parseDeleteBody(req.body);
    if (!body.ok) return void res.status(400).json({ ok: false, error: body.error });
    if (('match' in body.value ? body.value.match.source : body.value.source) === 'recordings') {
      if (!rec) return void res.status(404).json({ ok: false, error: 'not available' });
      rec.service.removeFor(body.value).then(async (out) => {
        for (const g of out.each) {
          await recordingDeleted(req, g);
          await acts?.onSession(await adminRef(req), 'recording_deleted', g.sessionId);
          rec.changed(g.sessionId);
        }
        res.json({ entries: out.entries, sessions: out.sessions, bytes: out.bytes, freed: out.freed });
      }).catch(storeFailed(res));
      return;
    }
    if (!history) return void res.status(404).json({ ok: false, error: 'not available' });
    // The sessions that lose entries are read before they go, so each owner can be told (#1078).
    const affected = acts ? await storedSessionsOf(history.history, body.value) : [];
    history.history.deleteBy(body.value).then(async (out) => {
      for (const sid of affected) await acts?.onSession(await adminRef(req), 'activity_deleted', sid);
      await audit(req, ACTIVITY_LOG_KINDS.deleted, deletedWords(out, body.value), { entries: out.entries, sessions: out.sessions, bytes: out.bytes, chosen: how(body.value) });
      res.json(out);
    }).catch(storeFailed(res));
  }));

  // ---- certificates (#577) -----------------------------------------------------------------------

  /** The renewer's view with the overlap's count of reporters still on the old CA (#588). */
  const certificatesView = async (r: ServingRenewer) => {
    const v = { ...r.view(), overlapDays: CROSS_DAYS, canOverlap: certs?.rotation?.().canOverlap() ?? true };
    if (!v.rotation) return v;
    const oldFp = v.rotation.previousCa.fingerprintSha256;
    const counts = await certs?.people?.store.reportersByIssuer(now());
    return { ...v, rotation: { ...v.rotation, reporters: { onOldCa: counts?.byIssuer[oldFp] ?? 0, total: counts?.total ?? 0 } } };
  };

  router.get('/certificates', asyncHandler(async (_req, res) => {
    if (!certs) return noCertificates(res);
    res.json({ ok: true, ...(await certificatesView(certs.renewer())), reporter: certs.settings.getReporter() });
  }));

  // The CA certificate to download, for a browser or a person who wants to check it (T8). It sits behind the unlocked Admin session like the rest of this page; there is no key to send.
  router.get('/certificates/ca.pem', (_req, res) => {
    if (!certs) return noCertificates(res);
    const pem = certs.renewer().caPem();
    if (!pem) return void res.status(404).json({ ok: false, error: 'no CA certificate' });
    res.type('application/x-pem-file').set('Content-Disposition', 'attachment; filename="podium-ca.pem"').send(pem);
  });

  // Flat body keyed as in SPEC 6: { "tls.serving.lifetimeDays": 90, "tls.serving.renewBeforeDays": 30 }.
  router.put('/certificates', asyncHandler(async (req, res) => {
    if (!certs) return noCertificates(res);
    const r = certs.renewer();
    const body: unknown = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return void res.status(400).json({ ok: false, error: 'give the settings to change, such as tls.serving.renewBeforeDays' });
    const out = await certs.settings.set(body as Record<string, unknown>);
    if (!out.ok) return void res.status(400).json({ ok: false, error: out.error });
    const s = out.settings;
    const rep = certs.settings.getReporter();
    await audit(req, 'tls_settings_changed', `Certificate settings: serving certificate lifetime ${s.lifetimeDays} days, renewed ${s.renewBeforeDays} days before it expires; a person's certificate lifetime ${rep.lifetimeDays} days; header countdown ${s.headerCountdown ? 'on' : 'off'}`, { changed: out.changed.join(','), lifetime_days: s.lifetimeDays, renew_before_days: s.renewBeforeDays, reporter_lifetime_days: rep.lifetimeDays, header_countdown: s.headerCountdown });
    res.json({ ok: true, ...r.view(), reporter: rep });
  }));

  router.post('/certificates/renew', asyncHandler(async (req, res) => {
    if (!certs) return noCertificates(res);
    const r = certs.renewer();
    void r.renewNow().then(async (out) => {
      if (!out.ok) {
        await audit(req, 'tls_serving_renew_failed', 'Renewing the serving certificate failed', {});
        return void res.status(500).json({ ok: false, error: out.error, ...r.view() });
      }
      await audit(req, 'tls_serving_renewed', 'Renewed the serving certificate', { not_after: out.serving.notAfter });
      res.json({ ok: true, ...r.view() });
    }).catch(() => void res.status(500).json({ ok: false, error: 'could not renew the serving certificate' }));
  }));

  // Rotate the CA. `{ endOverlap: false }` is the planned rotation with an overlap, `{ endOverlap: true }` the hard cutover after a leaked key (#588).
  router.post('/certificates/rotate-ca', asyncHandler(async (req, res) => {
    if (!certs?.rotation) return noCertificates(res);
    const r = certs.renewer();
    const rot = certs.rotation();
    const body: unknown = req.body;
    const endOverlap = body && typeof body === 'object' ? (body as { endOverlap?: unknown }).endOverlap : undefined;
    if (typeof endOverlap !== 'boolean') return void res.status(400).json({ ok: false, error: 'say whether to end the overlap now: { "endOverlap": true | false }' });
    void rot.rotate(endOverlap).then(async (out) => {
      await audit(req, 'tls_ca_rotated', endOverlap ? 'Rotated the certificate authority and ended the overlap: every reporter needs a reissued config' : 'Rotated the certificate authority; the old one stays trusted until it is retired', { overlap: out.overlap, connections_closed: out.closed, ca_not_after: out.ca.notAfter });
      res.json({ ok: true, ...(await certificatesView(r)), reporter: certs?.settings.getReporter() });
    }).catch((err: unknown) => {
      // A TlsError says what is wrong in words the Admin can use; anything else is not shown.
      if (err instanceof TlsError) return void res.status(409).json({ ok: false, error: err.message });
      res.status(500).json({ ok: false, error: 'could not rotate the certificate authority' });
    });
  }));

  // Retire the old CA once no reporter needs it. The reply names how many were still on it (#588).
  router.post('/certificates/retire-ca', asyncHandler(async (req, res) => {
    if (!certs?.rotation) return noCertificates(res);
    const r = certs.renewer();
    const rot = certs.rotation();
    const before = (await certificatesView(r)).rotation;
    void rot.retire().then(async (out) => {
      if (!out || !before) return void res.status(409).json({ ok: false, error: 'there is no old CA to retire' });
      const refused = 'reporters' in before ? before.reporters.onOldCa : 0;
      await audit(req, 'tls_ca_retired', `Retired the old certificate authority; ${refused} reporter${refused === 1 ? '' : 's'} still used it and now need a reissued config`, { reporters_refused: refused, connections_closed: out.closed });
      res.json({ ok: true, refused, connectionsClosed: out.closed, ...(await certificatesView(r)), reporter: certs?.settings.getReporter() });
    }).catch(() => void res.status(500).json({ ok: false, error: 'could not retire the old certificate authority' }));
  }));

  // ---- Session recording (#353) ---------------------------------------------------------------

  const RECORDING_STATES_LISTED = ['recording', 'stopped', 'limit'] as const;

  router.get('/recordings', asyncHandler(async (req, res) => {
    if (!rec) return void res.status(404).json({ ok: false, error: 'not available' });
    const q = req.query as Record<string, unknown>;
    const paging = parsePaging(q);
    if (!paging.ok) return void res.status(400).json({ ok: false, error: paging.error });
    const state = q.state === undefined || q.state === '' ? undefined : (RECORDING_STATES_LISTED as readonly unknown[]).find((s) => s === q.state);
    if (q.state !== undefined && q.state !== '' && state === undefined) return void res.status(400).json({ ok: false, error: `state must be one of ${RECORDING_STATES_LISTED.join(', ')}` });
    if (q.q !== undefined && (typeof q.q !== 'string' || q.q.length > 200)) return void res.status(400).json({ ok: false, error: 'q must be text of at most 200 characters' });
    res.json(await rec.service.adminList({ ...paging.value, state: state as Exclude<RecordingState, 'off'> | undefined, q: q.q as string | undefined }));
  }));

  router.post('/recordings/:sessionId/stop', asyncHandler(async (req, res) => {
    if (!rec) return void res.status(404).json({ ok: false, error: 'not available' });
    const sid = req.params.sessionId;
    const out = await rec.service.stop(sid, await adminName(req));
    if (!out) return void res.status(404).json({ ok: false, error: 'this session has no recording' });
    if (out.changed) {
      await audit(req, 'recording_stopped', `Stopped the recording of ${shortId(sid)}`, { session_id: sid });
      await acts?.onSession(await adminRef(req), 'recording_stopped', sid);
      rec.changed(sid);
    }
    res.json({ ok: true, grant: out.grant });
  }));

  router.delete('/recordings/:sessionId', asyncHandler(async (req, res) => {
    if (!rec) return void res.status(404).json({ ok: false, error: 'not available' });
    const sid = req.params.sessionId;
    if (!(await rec.service.has(sid))) return void res.status(404).json({ ok: false, error: 'this session has no recording' });
    rec.service.removeMany([sid]).then(async (out) => {
      for (const g of out.each) {
        await recordingDeleted(req, g);
        await acts?.onSession(await adminRef(req), 'recording_deleted', g.sessionId);
      }
      rec.changed(sid);
      res.json({ ok: true, entries: out.entries, bytes: out.bytes });
    }).catch(storeFailed(res));
  }));

  if (opts.reports) router.use('/reports', createReportRouter({ ...opts.reports, platforms: opts.reports.platforms ?? (reporters ? (since) => reporters.platformCounts(since) : undefined) }));

  router.get('/log', asyncHandler(async (req, res) => {
    // The line of an Admin's search of a project's memories holds the words searched for, which another Admin does not read (#1587, DECISIONS 82).
    const log = await people.listLog(paging(req));
    const me = (await adminRef(req)).name;
    const rows = log.rows.map((r) => (r.kind === SEARCH_LOG_KIND && r.actor !== me ? { ...r, detail: redactSearchLog(r.detail) } : r));
    res.json({ ...log, rows, ...(opts.logRetainMs === undefined ? {} : { retainMs: opts.logRetainMs }) });
  }));

  router.use((err: Error & { type?: string }, req: Request, res: Response, _next: NextFunction) => {
    void _next;
    // A body the parser refused is the client's. Anything else reached here from a handler that rejected (a store that failed, say) and
    // is answered the same way, but it is logged, or the failure would leave no trace.
    if (!(err instanceof SyntaxError) && !err.type?.startsWith('entity.')) {
      logger.error('request.failed', `podium: admin request failed: ${err.message}`, { route: `${req.baseUrl}${req.path}`, method: req.method, reason: err.message, status: 400 });
    }
    res.status(400).json({ ok: false, error: err instanceof SyntaxError ? 'bad JSON' : 'bad request' });
  });

  return router;
}
