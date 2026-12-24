// Routes for orchestrator messaging (#347, #412, SPEC 7.1, 7.7), mounted on the fleet router.
//
// Three sides. The mod's routes (list peers, send, ask for access, answer a request, say what became of a delivery)
// take X-Podium-Token, checked as for a report; the credential must be a person's token that owns the session, and the
// session's last report must have said `peers: true`. The owner's routes live under /respond, on responding's browser
// router, so they share its sign-in cookie, its cross-site check and its no-store header; they act only on the
// signed-in person's own reporters. One open read, /peers/traffic, gives the counts and states Traffic draws for
// everyone, never the text. The text of a message is never logged here: the Admin log and the server log get who, to
// whom, whose and what happened.
import { AsyncLocalStorage } from 'node:async_hooks';
import { type Request, type RequestHandler, type Response, type Router } from 'express';
import { jsonBody } from '../jsonBody.js';
import type { Fleet } from './fleet.js';
import type { Identity } from './routes.js';
import { ADMIN_OWNER, ADMIN_SECRET_ACTOR, LEVEL_WORDS, REFUSED_TOKEN_RETAIN_MS, type PeerReply } from '../storage/rows.js';
import type { PeopleStoreApi, ReporterStoreApi } from '../storage/types.js';
import { PEER_ANSWERS, PEER_DROP_WORDS, PEER_LEVELS, PEER_LIMITS, PEER_RESULTS, type PeerAnswer, type PeerLevel, type PeerResult } from './protocol.js';
import type { Actor, LiveOrchestrator, MachineName, MessageRow, MessageTrail, PeerRequestRow, Refusal, ReporterRef, RightsTrail } from './peerTypes.js';
import type { Logger } from '../logging/logger.js';
import { asyncHandler, type NamedParams } from './asyncHandler.js';
import { REFUSED_WORDS, reporterRefused } from './refusedReporters.js';
import { agentGate, refuser, sourceOf } from './routeGate.js';
import { isPersonId } from './chatTypes.js';
import { cleanPeerText } from '../storage/peerText.js';
import { REDACTED, scrubStored } from '../logging/redact.js';

/** How many `[redacted]` marks a text holds: the server's replacements are the marks it has after the scrub less the ones the sender already put in. */
const marksIn = (t: string): number => t.split(REDACTED).length - 1;

export interface PeerDeps {
  fleet: Fleet;
  /** The admin secret; null when authentication is off, and messaging with it. */
  token: string | null;
  people: PeopleStoreApi | null;
  /** The reporters store, for the person's own refused token reporters (#684); absent in a test that has none. */
  reporters?: ReporterStoreApi | null;
  logger: Logger;
  requireCertificate: RequestHandler<NamedParams>;
  identityOf: (res: Response) => Identity;
}

/** What responding's browser router lends the owner's routes. */
export interface BrowserHelpers {
  viewerOf: (req: Request) => Promise<{ name: string; actor: string; admin: boolean; personId: number | null } | null>;
}

/** A message holds at most 20,000 characters, up to four bytes each, plus the JSON around it. */
const MESSAGE_BODY_LIMIT = '128kb';
const DAY_MS = 86_400_000;
/** How a sent message waits, as its Admin log row says it. */
const SENT_WORDS = { approval: 'waiting for approval', sent: 'handed to the receiver', turn: 'waiting for the receiver to answer a permission prompt' } as const;

/** Authentication on and the Admin's flag. The reporter's `peers` option is the session's own, checked per request. */
export const peersEnabled = (fleet: Fleet, token: string | null): boolean => token !== null && fleet.peers.flagOn();

/** The `range` of a conversations read: live sessions (the default), the last 24 hours, or the last 30 days. */
export function rangeOf(raw: unknown, now: number): { since?: number; liveOnly?: boolean } | null {
  if (raw === undefined || raw === 'live') return { liveOnly: true };
  if (raw === '24h') return { since: now - DAY_MS };
  if (raw === '30d') return { since: now - 30 * DAY_MS };
  return null;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function send(res: Response, out: Refusal): void {
  res.status(out.status).json({ ok: false, error: out.error });
}

/**
 * Writes every right and message event to the Admin log and the server log, never a message's text. Returns the
 * wrapper the routes use so a row names the address of the request that caused it ('server' for a sweep or a report).
 */
function wirePeerLogs(fleet: Fleet, people: PeopleStoreApi | null, logger: Logger): <T>(src: string, fn: () => T) => T {
  // The peer calls run later, under the storage lock, so the address is carried with the call and not in a variable
  // the caller resets as soon as it has started them.
  const sources = new AsyncLocalStorage<string>();
  const withSource = <T>(src: string, fn: () => T): T => sources.run(src, fn);
  const actorName = (a: Actor): string => (a.name === ADMIN_OWNER ? ADMIN_SECRET_ACTOR : a.name);
  const pair = (m: MessageRow): string => `${m.author === 'person' ? `${m.fromName} (a person)` : `${m.fromName} on ${m.fromMachine}`} to ${m.toSession.startsWith('person:') ? `${m.toName} (a person)` : `${m.toName} on ${m.toMachine}`}, ${m.owner}'s`;
  const short = (id: string): string => id.slice(0, 12);
  const row = (kind: string, detail: string, actor: string | null, fields: Record<string, unknown>) => {
    // Called from the peer service's synchronous events: the entry is queued now, in order, and the server-log line follows it.
    const from = sources.getStore() ?? 'server';
    void Promise.resolve(people?.log(kind, detail, from, fleet.now(), actor))
      .then(() => logger.info(`peers.${kind.replace(/^peer_/, '')}`, `podium: ${detail}`, { ...fields, source: from }))
      .catch((err: Error) => logger.warn('peers.trail_failed', `podium: could not log a messaging event: ${err.message}`, { reason: err.message }));
  };

  fleet.peers.onMessage = (t: MessageTrail) => {
    // Chat moves the mention a person wrote to another person's agent, and signals both sides (#1034). It never stops the log below: a failure is Chat's own warning.
    fleet.chat.peerTrail(t);
    const m = t.message;
    const fields = { owner: m.owner, from_session: m.fromSession, to_session: m.toSession, message_id: short(m.id) };
    if (t.kind === 'sent') {
      const how = t.approvalWhy === 'round-trips' ? 'waiting for approval past the round-trip limit' : SENT_WORDS[t.state];
      row('peer_sent', `Message from ${pair(m)}: sent, ${how} [${short(m.id)}]`, m.owner, { ...fields, state: t.state });
    } else if (t.kind === 'delivered') row('peer_delivered', `Message from ${pair(m)}: delivered [${short(m.id)}]`, m.owner, { ...fields, waited_ms: Math.max(0, m.stateAt - m.sentAt) }); // how long it waited before the agent took it (#1252)
    else if (t.kind === 'approved') row('peer_approved', `Message from ${pair(m)}: approved [${short(m.id)}]`, actorName(t.actor), { ...fields, admin: t.actor.admin });
    else if (t.kind === 'declined') row('peer_declined', `Message from ${pair(m)}: declined [${short(m.id)}]`, actorName(t.actor), { ...fields, admin: t.actor.admin });
    else row('peer_dropped', `Message from ${pair(m)}: dropped, ${PEER_DROP_WORDS[t.why] ?? t.why} [${short(m.id)}]`, m.owner, { ...fields, why: t.why });
  };

  const requestRow = (machine: MachineName, kind: string, r: PeerRequestRow, actor: string, prefix = '') => {
    const what = r.kind === 'message' ? 'a message' : `${machine(r.fromKey)} to ${machine(r.toKey)}: ${r.level ? LEVEL_WORDS[r.level] : ''}`;
    row(kind, `${prefix}${what}, ${r.owner}'s [${short(r.id)}]`, actor, { owner: r.owner, request_id: short(r.id), request_kind: r.kind });
  };

  fleet.peers.onRights = (t: RightsTrail, machine: MachineName) => {
    switch (t.kind) {
      case 'set':
        row('peer_right_set', `${machine(t.right.from)} to ${machine(t.right.to)}, ${t.right.owner}'s: ${LEVEL_WORDS[t.right.level]}`, actorName(t.actor), { owner: t.right.owner, from_key: t.right.from, to_key: t.right.to, level: t.right.level, admin: t.actor.admin });
        break;
      case 'person-link':
        row(`peer_person_link_${t.op === 'allow' ? 'opened' : t.op === 'pause' ? 'paused' : t.op === 'resume' ? 'resumed' : 'removed'}`, `Link between ${t.person.slice('person:'.length)} (a person) and ${machine(t.toKey)}, ${t.owner}'s: ${t.op === 'allow' ? 'opened' : t.op === 'pause' ? 'paused' : t.op === 'resume' ? 'resumed' : 'removed'}`, actorName(t.actor), { owner: t.owner, person: t.person, to_key: t.toKey, admin: t.actor.admin });
        break;
      case 'paused':
      case 'resumed':
      case 'removed':
        row(`peer_right_${t.kind}`, `Link between ${machine(t.a)} and ${machine(t.b)}, ${t.owner}'s: ${t.kind}`, actorName(t.actor), { owner: t.owner, a_key: t.a, b_key: t.b, admin: t.actor.admin });
        break;
      case 'access-requested':
        requestRow(machine, 'peer_access_requested', t.request, t.request.owner, `${t.request.by} asked for `);
        break;
      case 'proposed':
      case 'accepted':
      case 'declined':
        requestRow(machine, `peer_right_${t.kind}`, t.request, actorName(t.actor));
        break;
      case 'defaults':
        row('peer_defaults_changed', `Messaging defaults changed, ${t.owner}'s`, actorName(t.actor), { owner: t.owner, admin: t.actor.admin });
        break;
    }
  };
  fleet.peers.withSource = withSource;
  return withSource;
}

/** For the report route: the messaging fields of the reply (6.1). Off unless every switch the server knows of is on. */
export function peerReplyFor(fleet: Fleet, token: string | null, sessionId: string, id: Identity): Promise<PeerReply> {
  return fleet.peers.replyFor(sessionId, peersEnabled(fleet, token) && id.kind === 'person');
}

export function mountPeerRoutes(router: Router, d: PeerDeps): void {
  const { fleet, logger } = d;
  const now = fleet.now;
  const json = jsonBody({ limit: MESSAGE_BODY_LIMIT });
  const withSource = wirePeerLogs(fleet, d.people, logger);
  const enabled = () => peersEnabled(fleet, d.token);

  const refuse = refuser(logger, 'peers.refused', { session: true });
  const modPeer = agentGate(fleet, d.identityOf, refuse, enabled);

  router.get('/sessions/:id/peers', d.requireCertificate, asyncHandler(async (req, res) => {
    const m = modPeer(req, res, await fleet.db.getSession(req.params.id!));
    if (!m) return;
    res.json({ ok: true, ...(await fleet.peers.messages.list(m.row.id)) });
  }));

  router.post('/sessions/:id/peers/messages', d.requireCertificate, json, asyncHandler(async (req, res) => {
    const m = modPeer(req, res, await fleet.db.getSession(req.params.id!));
    if (!m) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const to = str(body.to);
    const text = str(body.text);
    if (to === null || !to.trim() || to.length > PEER_LIMITS.address) return void res.status(400).json({ ok: false, error: 'to must be name@machine', path: '$.to' });
    if (text === null) return void res.status(400).json({ ok: false, error: 'text must be a string', path: '$.text' });
    // The reporter redacts before it sends, but it cannot know Podium's own credentials, and an older or other client may not redact at all: the server
    // scrubs as Chat does (`ChatCore.redact`), once, before the length is judged and before any adapter stores the text (#1329).
    const clean = scrubPeerText(text, d.token);
    const redactions = marksIn(clean) - marksIn(text);
    const out = await withSource(sourceOf(req), () => fleet.peers.messages.send(m.row.id, to, clean));
    if (!out.ok) {
      refuse(req, res, out.status, out.error);
      return;
    }
    res.status(202).json(redactions > 0 ? { ...out, redactions } : out);
  }));

  router.post('/sessions/:id/peers/access', d.requireCertificate, json, asyncHandler(async (req, res) => {
    const m = modPeer(req, res, await fleet.db.getSession(req.params.id!));
    if (!m) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const to = str(body.to);
    // The same scrub as a message's text, so a reason never reaches storage, the console or a toast with a Podium credential (#1336).
    const reason = scrubPeerText(str(body.reason) ?? '', d.token);
    if (body.right !== 'see' && body.right !== 'send') return void res.status(400).json({ ok: false, error: 'right must be see or send', path: '$.right' });
    if (to === null || !to.trim() || to.length > PEER_LIMITS.address) return void res.status(400).json({ ok: false, error: 'to must be a machine, or name@machine', path: '$.to' });
    const target = reporterNamed(await fleet.peers.reporters.ofOwner(m.o.ownerId), to);
    if ('error' in target) return void refuse(req, res, target.status, target.error);
    const out = await withSource(sourceOf(req), () =>
      fleet.peers.rights.requestAccess({ ownerId: m.person.id, fromKey: m.o.reporterKey, toKey: target.key, right: body.right as 'see' | 'send', reason, by: m.o.name, fromSession: m.row.id }),
    );
    if (!out.ok) return void refuse(req, res, out.status, out.error);
    if (out.state === 'asked') res.status(202).json({ ok: true, state: 'asked', requestId: out.request.id, to: target.machine });
    else if (out.state === 'allowed') res.json({ ok: true, state: 'allowed', level: out.applied.level, to: target.machine });
    else res.json({ ok: true, state: 'declined', to: target.machine });
  }));

  router.post('/sessions/:id/peers/requests/:requestId', d.requireCertificate, json, asyncHandler(async (req, res) => {
    const m = modPeer(req, res, await fleet.db.getSession(req.params.id!));
    if (!m) return;
    const answer = (req.body as { answer?: unknown } | undefined)?.answer;
    if (!(PEER_ANSWERS as readonly unknown[]).includes(answer)) return void res.status(400).json({ ok: false, error: 'answer must be allow, decline or deliver', path: '$.answer' });
    // The session that sent or asked, and the one a message went to, may not answer: an agent that approves its own request
    // (or one that was written to, approving the writer) is no check by the owner (#1051). A third session of the owner may.
    const open = (await fleet.peers.rights.openRequests(m.person.id)).find((r) => r.id === req.params.requestId);
    if (open) {
      const msg = open.messageId ? await fleet.peers.messages.message(open.messageId) : null;
      if (open.fromSession === m.row.id || msg?.fromSession === m.row.id || msg?.toSession === m.row.id) {
        return void refuse(req, res, 403, 'the session this request is about cannot answer it: answer it in the console, or in another of your sessions');
      }
    }
    const { out, paused } = await withSource(sourceOf(req), () => fleet.peers.answerPaused(req.params.requestId!, m.person.id, answer as PeerAnswer, { name: m.person.name, admin: false }));
    if (!out.ok) return void refuse(req, res, out.status, out.error);
    // The level the right now has, which raise() can make higher than the request's, so /podium allow names it (#414).
    const applied = 'applied' in out ? out.applied : null;
    // A delivered message on a paused link waits for Resume link, so /podium deliver says so rather than "when its turn ends".
    res.json({ ok: true, outcome: out.request.outcome, ...(applied ? { level: applied.level } : {}), ...(paused ? { paused: true } : {}) });
  }));

  router.post('/sessions/:id/peers/deliveries/:deliveryId/result', d.requireCertificate, json, asyncHandler(async (req, res) => {
    const m = modPeer(req, res, await fleet.db.getSession(req.params.id!));
    if (!m) return;
    const result = (req.body as { result?: unknown } | undefined)?.result;
    if (!(PEER_RESULTS as readonly unknown[]).includes(result)) return void res.status(400).json({ ok: false, error: 'result must be took, queued or refused', path: '$.result' });
    const out = await withSource(sourceOf(req), () => fleet.peers.messages.result(m.row.id, req.params.deliveryId!, result as PeerResult));
    if (out === 'unknown') return void res.status(404).json({ ok: false, error: 'unknown delivery' });
    res.json({ ok: true });
  }));

  /**
   * Traffic's open read (8.1): which orchestrators talk, and how much, for anyone who can read the console. Never the text. A conversation with a person at
   * one end is that person's Chat, which is not for anyone who can read the console, so it is left out (#1051).
   */
  router.get('/peers/traffic', asyncHandler(async (req, res) => {
    const range = rangeOf(req.query.range, now());
    if (!range) return void res.status(400).json({ ok: false, error: 'range must be live, 24h or 30d' });
    if (!enabled()) return void res.json({ enabled: false, conversations: [] });
    const conversations = (await fleet.peers.messages.conversations(range)).filter((c) => !isPersonId(c.a.sessionId) && !isPersonId(c.b.sessionId));
    res.json({ enabled: true, conversations, retainDays: (await fleet.peers.settings.get()).retainDays, serverTime: now() });
  }));
}

/** Free text an agent wrote, cleaned and scrubbed of the admin secret and secret-shaped values, as Chat's `ChatCore.redact` does: the one rule for peer text (#1329, #1336). */
function scrubPeerText(text: string, adminSecret: string | null | undefined): string {
  return scrubStored(cleanPeerText(text), adminSecret ? [adminSecret] : [], true);
}

/** One of the owner's reporters by its machine name (or the machine part of `name@machine`), case-insensitively. */
function reporterNamed(mine: ReporterRef[], to: string): ReporterRef | { status: 404 | 409; error: string } {
  const at = to.lastIndexOf('@');
  const want = (at >= 0 ? to.slice(at + 1) : to).trim().toLowerCase();
  const named = mine.filter((r) => !r.adminSecret && r.machine.toLowerCase() === want);
  // Two harnesses on one machine share its name (#967); one that never sent the peers option (a reporter with it off) is not the one meant.
  const found = named.length > 1 && named.some((r) => r.peers !== null) ? named.filter((r) => r.peers !== null) : named;
  if (found.length === 1) return found[0]!;
  if (found.length > 1) return { status: 409, error: `Two of your reporters are called ${want}. Ask your person to tell them apart on My reporters.` };
  return { status: 404, error: `No reporter of yours is called ${want}. Run podium_peers for the machines you have.` };
}

/** The owner's routes, on responding's browser router: My reporters (C4) and the conversations Traffic opens (C6). */
export function mountPeerBrowserRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet, logger } = d;
  const now = fleet.now;
  const enabled = () => peersEnabled(fleet, d.token);
  const withSource = <T>(src: string, fn: () => T): T => fleet.peers.withSource(src, fn);

  const refuse = refuser(logger, 'peers.refused');

  /** The signed-in person whose reporters a route manages; the admin secret has none. Otherwise answers and returns null. */
  const owner = async (req: Request, res: Response): Promise<{ name: string; personId: number; actor: Actor } | null> => {
    if (!enabled()) {
      refuse(req, res, 403, 'orchestrator messaging is off');
      return null;
    }
    const v = await h.viewerOf(req);
    if (!v) {
      refuse(req, res, 403, 'sign in to manage your reporters');
      return null;
    }
    if (v.personId === null) {
      refuse(req, res, 403, 'the admin secret has no reporters of its own: sign in with your own name and token');
      return null;
    }
    return { name: v.name, personId: v.personId, actor: { name: v.actor, admin: false } };
  };

  const liveOn = (key: string) =>
    fleet
      .liveIds()
      .map((id) => fleet.peers.messages.live(id))
      .filter((o): o is LiveOrchestrator => !!o && o.reporterKey === key)
      .map((o) => ({ sessionId: o.sessionId, name: o.name, status: o.status, peers: o.peers === true }));

  /**
   * The signed-in person's own token reporters that were refused over HTTP, with when and how many times (#684, DECISIONS 86): what My reporters shows as refused, needing a reporter config.
   * It is the person's own record and no one else's: there is no Admin read of it, so nothing here needs the notice an Admin read of a person's content carries. It does not depend on messaging being on.
   * A person with a certificate for the same machine has no row: the record is cleared by the first report with a certificate.
   */
  browser.get('/peers/refused', asyncHandler(async (req, res) => {
    const v = await h.viewerOf(req);
    if (!v || v.personId === null) return void refuse(req, res, 403, v ? 'the admin secret has no reporters of its own: sign in with your own name and token' : 'sign in to see your reporters');
    const t = now();
    res.json({ refused: (await d.reporters?.refusedTokenReporters(v.personId, t)) ?? [], retainDays: Math.round(REFUSED_TOKEN_RETAIN_MS / 86_400_000), serverTime: t });
  }));

  browser.get('/peers', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const t = now();
    const v = await fleet.peers.ownerView(me.personId, t);
    res.json({
      enabled: true,
      owner: me.name,
      // Each reporter's state and last report as Admin > Reporters has them (#415), timed by the server's clock as there.
      serverTime: t,
      serverStartedAt: v.serverStartedAt,
      reporters: await Promise.all(v.reporters.map(async (r) => ({ ...r, live: liveOn(r.key), adminRespond: await fleet.adminAllowedFor(r.key) }))),
      rights: v.rights,
      defaults: v.defaults,
      limits: v.limits,
      requests: v.requests,
    });
  }));

  browser.put('/peers/rights', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (!(PEER_LEVELS as readonly unknown[]).includes(b.level)) return void res.status(400).json({ ok: false, error: 'level must be none, see, ask or send', path: '$.level' });
    if (typeof b.from !== 'string' || typeof b.to !== 'string') return void res.status(400).json({ ok: false, error: 'from and to must be reporter keys' });
    const out = await withSource(sourceOf(req), () => fleet.peers.rights.setRight(me.personId, b.from as string, b.to as string, b.level as PeerLevel, me.actor));
    if (!out.ok) return void send(res, out);
    res.json(out);
  }));

  /** Pause link or Resume link: both directions, at once, keeping the rights. */
  browser.put('/peers/links', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.a !== 'string' || typeof b.b !== 'string' || typeof b.paused !== 'boolean') return void res.status(400).json({ ok: false, error: 'a and b must be reporter keys, paused a boolean' });
    const out = await withSource(sourceOf(req), () => fleet.peers.rights.pauseLink(me.personId, b.a as string, b.b as string, b.paused as boolean, me.actor));
    if (!out.ok) return void send(res, out);
    res.json(out);
  }));

  /** Remove link: both directions lose every right, and a message still waiting on it is dropped. */
  browser.delete('/peers/links', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.a !== 'string' || typeof b.b !== 'string') return void res.status(400).json({ ok: false, error: 'a and b must be reporter keys' });
    const out = await withSource(sourceOf(req), () => fleet.peers.removeLink(me.personId, b.a as string, b.b as string, me.actor));
    if (!out.ok) return void send(res, out);
    res.json(out);
  }));

  /** The owner gives or takes back an Admin's say to respond to their sessions on one of their reporters (#1251). Off by default. */
  browser.put('/peers/reporters/:key/admin-respond', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const allow = (req.body as { allow?: unknown } | undefined)?.allow;
    if (typeof allow !== 'boolean') return void res.status(400).json({ ok: false, error: 'allow must be true or false', path: '$.allow' });
    const key = req.params.key!;
    const ref = await fleet.peers.reporters.get(key);
    if (!ref || ref.ownerId === null || ref.ownerId !== me.personId) return void res.status(404).json({ ok: false, error: 'no such reporter' });
    // Turning it on for a reporter the server refuses changes nothing, and the page's switch is off and disabled there (#1693).
    if (allow && (await reporterRefused(d, me.personId, key, now()))) return void res.status(403).json({ ok: false, error: REFUSED_WORDS, code: 'reporter-refused' });
    const out = await withSource(sourceOf(req), () => fleet.setAdminAllowed(key, allow, me.actor));
    if (!out.ok) return void send(res, out);
    res.json({ ok: true, adminRespond: allow });
  }));

  browser.put('/peers/defaults', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const out = await withSource(sourceOf(req), () => fleet.peers.setDefaults(me.personId, (req.body ?? {}) as Record<string, unknown>, me.actor));
    if (!out.ok) return void send(res, out);
    res.json(out);
  }));

  browser.post('/peers/requests/:requestId', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const answer = (req.body as { answer?: unknown } | undefined)?.answer;
    if (!(PEER_ANSWERS as readonly unknown[]).includes(answer)) return void res.status(400).json({ ok: false, error: 'answer must be allow, decline or deliver', path: '$.answer' });
    const out = await withSource(sourceOf(req), () => fleet.peers.answer(req.params.requestId!, me.personId, answer as PeerAnswer, me.actor));
    if (!out.ok) return void send(res, out);
    res.json({ ok: true, outcome: out.request.outcome });
  }));

  browser.get('/peers/conversations', asyncHandler(async (req, res) => {
    const me = await owner(req, res);
    if (!me) return;
    const range = rangeOf(req.query.range, now());
    if (!range) return void res.status(400).json({ ok: false, error: 'range must be live, 24h or 30d' });
    res.json({ conversations: await fleet.peers.messages.conversations({ ...range, ownerId: me.personId }) });
  }));

  /** One conversation's messages, with their text: only its owner, or an Admin (the admin secret or an Administrator). */
  browser.get('/peers/conversations/:a/:b', asyncHandler(async (req, res) => {
    if (!enabled()) return void refuse(req, res, 403, 'orchestrator messaging is off');
    const v = await h.viewerOf(req);
    if (!v) return void refuse(req, res, 403, 'sign in to read a conversation');
    const rows = await fleet.peers.messages.conversation(req.params.a!, req.params.b!);
    if (!rows.length) return void res.status(404).json({ ok: false, error: 'no such conversation' });
    const owns = v.personId !== null && rows[0]!.ownerId === v.personId;
    if (!v.admin && !owns) return void refuse(req, res, 403, 'only its owner and an Admin can read a conversation');
    // An Admin reads a person's Chat only in Chat, where the read is recorded and the people in it are told (#1051). This route does neither.
    if (!owns && isPersonChat(rows)) return void refuse(req, res, 403, CHAT_ONLY);
    // An Admin who is not its owner is recorded before the text is answered, and the owner is told in the console and in podium-reporter (#1072).
    if (!owns && !await fleet.chat.noteConversationRead(v, req.params.a!, req.params.b!)) return void res.status(404).json({ ok: false, error: 'no such conversation' });
    // The owner also gets the records of an Admin reading a held message of this conversation (#1389), which have a thread of their own.
    const requestReads = owns ? { requestReads: await fleet.chat.adminReads.requestRecordsOf(v.personId!, [req.params.a!, req.params.b!]) } : {};
    res.json({ messages: rows.map(messageView), ...requestReads });
  }));
}

/** Why an Admin is turned away from a person's Chat on a route that does not tell the person. */
export const CHAT_ONLY = "this conversation is a person's Chat. An Admin reads it in Chat, where the people in it are told";

/**
 * Whether stored messages are a person's Chat: a person is at one end, or a person wrote one. Its text is read through Chat only, which records an Admin's
 * read, shows the people a notice and tells their reporter (#1051). Every route that returns a conversation's text checks it before answering an Admin.
 */
export function isPersonChat(rows: MessageRow[]): boolean {
  return rows.some((m) => m.author === 'person' || isPersonId(m.fromSession) || isPersonId(m.toSession));
}

/** A message as a conversation shows it: who, to whom, when, where it is, and its text drawn as text by the page. */
export function messageView(m: MessageRow) {
  return {
    id: m.id,
    from: { sessionId: m.fromSession, name: m.fromName, machine: m.fromMachine, reporterKey: m.fromKey },
    to: { sessionId: m.toSession, name: m.toName, machine: m.toMachine, reporterKey: m.toKey },
    owner: m.owner,
    text: m.text,
    sentAt: m.sentAt,
    state: m.state,
    stateAt: m.stateAt,
    why: m.why,
    approved: m.approved,
  };
}
