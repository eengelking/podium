// Orchestrator messaging (#347, #412, SPEC 7.7) on MariaDB (#823): the one place the rights store, the message store and the
// Admin's settings meet. Every method is async; the glue in peers.ts runs each storage-touching one as one transaction.
import { MariaPeerRights } from './peerRights.js';
import { MariaPeerMessages } from './peerMessages.js';
import { MariaPeerSettings } from './peerSettings.js';
import { takesMessages, isPersonKey, type LinkPauser, type PersonLinkOp, type Actor, type MachineName, type RightRow, type AnswerOutcome, type MessageTrail, type OwnerRequestView, type PeerRequestRow, type Refusal, type RightsTrail } from '../../fleet/peerTypes.js';
import { PEER_LIMITS, type PeerAnswer, type PeerRequest, type Report } from '../../fleet/protocol.js';
import { LEVEL_WORDS, type PeerReply, type OwnerPeersView, type AdminPeersView, type PageIn, type PeerRequestWords } from '../rows.js';
import { adminRequests, wordsOf } from '../peerRequestViews.js';
import { clampPage } from './people.js';
import type { AsyncPeerReporterLookup } from '../types.js';
import type { MariaDbConn } from './conn.js';
import { dropPinsOf } from './chatPins.js';

/** A message whose agent the server no longer holds; a person's end (`person:<id>`) is never a session. */
const ORPHAN_WHERE = "(substr(from_session, 1, 7) <> 'person:' AND from_session NOT IN (SELECT id FROM sessions)) OR (substr(to_session, 1, 7) <> 'person:' AND to_session NOT IN (SELECT id FROM sessions))";

/** The keys of the reporters a trail names, so their machine names can be read before the handler runs. */
function trailKeys(t: object): string[] {
  const keys = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v !== 'object' || v === null) return;
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && ['from', 'to', 'a', 'b', 'fromKey', 'toKey'].includes(k)) keys.add(x);
      else if (typeof x === 'object') walk(x);
    }
  };
  walk(t);
  return [...keys];
}

export class MariaPeerService {
  readonly settings: MariaPeerSettings;
  readonly rights: MariaPeerRights;
  readonly messages: MariaPeerMessages;
  /** Replaced by the routes, so a right's event reaches the logs. */
  onRights: (t: RightsTrail, machine: MachineName) => void = () => {};
  /** Replaced by the routes, so a message's event reaches the logs. */
  onMessage: (t: MessageTrail, machine: MachineName) => void = () => {};

  constructor(
    db: MariaDbConn,
    readonly reporters: AsyncPeerReporterLookup,
    private readonly now: () => number = Date.now,
    /** The Admin's `peer-messaging` flag. */
    readonly flagOn: () => boolean = () => false,
  ) {
    this.db = db;
    this.settings = new MariaPeerSettings(db);
    this.rights = new MariaPeerRights(db, reporters, now, async (t) => this.onRights(t, await this.machineNames(t)));
    this.messages = new MariaPeerMessages(
      db,
      {
        effective: (from, to) => this.rights.effective(from, to),
        effectiveMany: (links) => this.rights.effectiveMany(links),
        limits: async (ownerId) => this.rights.limits(ownerId, await this.settings.limits()),
        limitsMany: async (ownerIds) => this.rights.limitsMany(ownerIds, await this.settings.limits()),
        personLink: (k, t) => this.rights.personLink(k, t),
        openMessageRequest: (input) => this.rights.openMessageRequest(input),
        closeMessageRequest: (id, outcome) => this.rights.closeMessageRequest(id, outcome),
      },
      reporters,
      now,
      async (t) => this.onMessage(t, await this.machineNames(t)),
    );
  }

  private readonly db: MariaDbConn;

  /** A lookup of machine names for the reporters a trail names, read now so the handler can use it at once. An unknown key names itself. */
  private async machineNames(t: object): Promise<MachineName> {
    const names = new Map<string, string>();
    for (const k of trailKeys(t)) names.set(k, (await this.reporters.get(k))?.machine ?? k);
    return (key) => names.get(key) ?? key;
  }

  /** After every accepted report from a reporter the server recorded (not the simulator, not settings hooks). */
  note(sessionId: string, reporterKey: string, owner: string, ownerId: number | null, report: Report): Promise<void> {
    const s = report.session;
    return this.messages.note({
      sessionId,
      reporterKey,
      owner,
      ownerId,
      name: s.name,
      machine: report.machine?.name ?? reporterKey,
      os: report.machine?.os ?? null,
      project: s.repoName ?? s.projectRoot,
      status: s.status,
      waitReason: s.waitReason,
      peers: s.peers,
    });
  }

  /**
   * The reply's messaging fields. `on` is the routes' gate (authentication, the flag, a person's session, the `peers`
   * option); with it off nothing is handed over. Messages go to a live orchestrator with no permission prompt open, running or not (#1252); notices and requests always.
   */
  async reply(sessionId: string, on: boolean): Promise<PeerReply> {
    const o = on ? this.messages.live(sessionId) : null;
    if (!o) return { peers: false, peerDeliveries: [], peerRequests: [] };
    const requests = (await this.rights.openRequests(o.ownerId, o.reporterKey)).slice(0, PEER_LIMITS.requests);
    const peerRequests: PeerRequest[] = [];
    for (const r of requests) peerRequests.push(await this.requestView(r));
    return { peers: true, peerDeliveries: await this.messages.deliveriesFor(sessionId, takesMessages(o)), peerRequests };
  }

  /**
   * `reply` with the routes' gate worked out here, in the same step as the reply: the orchestrator is live with the `peers`
   * option on and its reporter is a person's. `allowed` is authentication, the flag, and a person's credential.
   */
  async replyFor(sessionId: string, allowed: boolean): Promise<PeerReply> {
    const o = this.messages.live(sessionId);
    const ref = o ? await this.reporters.get(o.reporterKey) : null;
    return this.reply(sessionId, allowed && o?.peers === true && !!ref && !ref.adminSecret);
  }

  /** A request as the owner's sessions and My reporters show it: machines by name, and a message's text for its approval. */
  async requestView(r: PeerRequestRow): Promise<PeerRequest> {
    // A person's end of a link (#1034) is not a machine: it reads "Podium Chat".
    const machine = async (key: string) => (isPersonKey(key) ? 'Podium Chat' : ((await this.reporters.get(key))?.machine ?? key));
    const m = r.messageId ? await this.messages.message(r.messageId) : null;
    return {
      id: r.id,
      kind: r.kind,
      at: r.createdAt,
      from: { machine: await machine(r.fromKey), name: m?.fromName ?? (r.kind === 'access' ? r.by : null) },
      to: { machine: await machine(r.toKey), name: m?.toName ?? null },
      level: r.level,
      by: r.by,
      reason: r.reason,
      text: m?.text ?? null,
    };
  }

  /** A request as the owner's read lists it: `requestView`, plus both reporters by key and the message it is about. */
  async ownerRequestView(r: PeerRequestRow): Promise<OwnerRequestView> {
    return { ...(await this.requestView(r)), fromKey: r.fromKey, toKey: r.toKey, messageId: r.messageId, fromPerson: isPersonKey(r.fromKey) };
  }

  /** The owner's defaults, checked against the Admin's limits as they are in the same step, so a limit the Admin just lowered holds. */
  async setDefaults(ownerId: number, patch: Record<string, unknown>, actor: Actor): ReturnType<MariaPeerRights['setDefaults']> {
    return this.rights.setDefaults(ownerId, patch, await this.settings.limits(), actor);
  }

  /**
   * The owner answers a request, from the browser or a session. A message's answer delivers or declines it; an access
   * request's answer reaches the orchestrator that asked as a notice. Either way it closes everywhere at once.
   */
  async answer(id: string, ownerId: number, answer: PeerAnswer, actor: Actor): Promise<AnswerOutcome | Refusal> {
    const out = await this.rights.answer(id, ownerId, answer, actor);
    if (!out.ok) return out;
    if ('message' in out) {
      if (out.message.deliver) {
        await this.messages.approve(out.message.id, actor);
        // Allowing a person's first message opens the link, so what they write next goes through without asking again (#1034).
        if (isPersonKey(out.request.fromKey)) await this.rights.setPersonLink(out.request.fromKey, out.request.toKey, 'allow', actor);
      } else await this.messages.decline(out.message.id, actor);
      return out;
    }
    const r = out.request;
    if (r.kind === 'access' && r.fromSession) {
      const to = (await this.reporters.get(r.toKey))?.machine ?? r.toKey;
      // The level the right has now: allowing never lowers one, so it can be above what was asked for.
      const level = out.applied?.level ?? r.level;
      const words = level ? LEVEL_WORDS[level].toLowerCase() : 'access';
      this.messages.notice(
        r.fromSession,
        r.outcome === 'allowed' ? `${r.owner} allowed your request for access to ${to}: ${words}. Run podium_peers to see what you can reach now.` : `${r.owner} declined your request for access to ${to}.`,
      );
    }
    return out;
  }

  /**
   * `answer`, and for a delivered message whether its link is paused, read in the same step so the answer's `paused` flag
   * is the one the delivery was made under.
   */
  answerPaused(id: string, ownerId: number, answer: PeerAnswer, actor: Actor): Promise<{ out: AnswerOutcome | Refusal; paused: boolean }> {
    return this.db.tx(async () => {
      const out = await this.answer(id, ownerId, answer, actor);
      const paused = out.ok && 'message' in out && out.message.deliver && (await this.rights.effective(out.request.fromKey, out.request.toKey)).paused;
      return { out, paused };
    });
  }

  /** What My reporters (GET /respond/peers) shows of one owner, read in one step. */
  ownerView(ownerId: number, now: number): Promise<OwnerPeersView> {
    return this.db.tx(async () => {
      const server = await this.settings.limits();
      const requests: OwnerRequestView[] = [];
      for (const r of await this.rights.openRequests(ownerId)) requests.push(await this.ownerRequestView(r));
      return {
        serverStartedAt: this.reporters.startedAt,
        reporters: (await this.reporters.ofOwnerSeen(ownerId, now)).filter((r) => !r.adminSecret),
        rights: await this.rights.rightsOf(ownerId),
        defaults: await this.rights.defaults(ownerId),
        limits: { server, effective: await this.rights.limits(ownerId, server) },
        requests,
      };
    });
  }

  /**
   * Admin > Reporters > a reporter (#347), or null for an unknown key. The stored rights and requests of every pair of the
   * owner's reporters, not only this one's: the page's Grid draws them all, in one read (#416). The effective levels are
   * this reporter's pairs only, for Pause all links: working them out for every pair would cost a few queries per pair on
   * each poll, and the Grid reads levels from the rights.
   */
  adminView(key: string, page: Partial<PageIn> = {}): Promise<AdminPeersView | null> {
    return this.db.tx(async () => {
      const ref = await this.reporters.get(key);
      if (!ref) return null;
      const owner = ref.ownerId;
      const mine = owner !== null && !ref.adminSecret ? (await this.reporters.ofOwner(ref.ownerId)).filter((r) => !r.adminSecret) : [];
      const keys = new Set(mine.map((r) => r.key));
      const effective: AdminPeersView['effective'] = [];
      for (const o of mine) {
        effective.push({ from: ref.key, to: o.key, ...(await this.rights.effective(ref.key, o.key)) });
        if (o.key !== ref.key) effective.push({ from: o.key, to: ref.key, ...(await this.rights.effective(o.key, ref.key)) });
      }
      const requests: OwnerRequestView[] = [];
      if (mine.length && owner !== null) {
        for (const r of (await this.rights.openRequests(owner)).filter((x) => keys.has(x.fromKey) && keys.has(x.toKey))) requests.push(await this.ownerRequestView(r));
      }
      const rights: RightRow[] = owner !== null ? (await this.rights.rightsOf(owner)).filter((r) => keys.has(r.from) && keys.has(r.to)) : [];
      return {
        reporter: ref,
        peers: mine,
        trust: owner !== null && mine.length ? (await this.rights.defaults(owner)).trust : false,
        rights,
        effective,
        ...adminRequests(requests, clampPage(page)),
      };
    });
  }

  /** One request with its words (#1389), or null. The Admin's read route records and tells the person before it answers any of it. */
  requestWords(id: string): Promise<PeerRequestWords | null> {
    return this.db.tx(async () => {
      const r = await this.rights.getRequest(id);
      return r ? wordsOf(r, await this.ownerRequestView(r), r.messageId ? await this.messages.message(r.messageId) : null) : null;
    });
  }

  /** Removes a link, and drops what still waits on it. */
  async removeLink(ownerId: number | null, a: string, b: string, actor: Actor): Promise<{ ok: true } | Refusal> {
    const out = await this.rights.removeLink(ownerId, a, b, actor);
    if (out.ok) await this.messages.linkRemoved(a, b);
    return out;
  }

  /** Opens, pauses, resumes or removes a person's link to another person's agent's reporter (#1034). A removal drops what still waits on it. */
  async setPersonLink(personKey: string, toKey: string, op: PersonLinkOp, actor: Actor, pausedBy?: LinkPauser): Promise<{ ok: true; right: RightRow | null } | Refusal> {
    const out = await this.rights.setPersonLink(personKey, toKey, op, actor, pausedBy);
    if (out.ok && op === 'remove') await this.messages.linkRemoved(personKey, toKey);
    return out;
  }

  ended(sessionId: string): Promise<void> {
    return this.messages.ended(sessionId);
  }

  async deleted(sessionIds: string[]): Promise<void> {
    if (sessionIds.length) await this.messages.deleted(sessionIds);
  }

  /** The flag went off: every held message is dropped. */
  dropAll(): Promise<void> {
    return this.messages.dropAll();
  }

  /**
   * The hourly sweep: conversations quiet for the Admin's period, closed requests past it, and messages whose session
   * the server no longer holds (sessions are deleted 30 days after they end).
   */
  retain(): Promise<{ messages: number; requests: number }> {
    return this.db.tx(async () => {
      const cutoff = this.now() - (await this.settings.retainMs());
      const quiet = await this.messages.retain(cutoff);
      // A message whose agent is gone has its pins go with it, since no one can read it again (#1036).
      await dropPinsOf(this.db, 'peer_messages', ORPHAN_WHERE, []);
      const orphans = await this.db.run(`DELETE FROM peer_messages WHERE ${ORPHAN_WHERE}`);
      return { messages: quiet + orphans, requests: await this.rights.retain(cutoff) };
    });
  }
}
