// Orchestrator messaging (#347, #412, SPEC 7.7): the one place the rights store, the message store and the Admin's
// settings meet. The fleet owns one PeerService; the routes in peerRoutes.ts and the report route call it, and set
// `onRights` and `onMessage` so every right and message event reaches the Admin log and the server log.
import type { DatabaseSync } from 'node:sqlite';
import { PeerRights } from './peerRights.js';
import { PeerMessages } from './peerMessages.js';
import { PeerSettings } from './peerSettings.js';
import { takesMessages, isPersonKey, type LinkPauser, type PersonLinkOp, type Actor, type MachineName, type RightRow, type AnswerOutcome, type MessageTrail, type OwnerRequestView, type PeerRequestRow, type Refusal, type PeerReporterLookup, type RightsTrail } from '../../fleet/peerTypes.js';
import { PEER_LIMITS, type PeerAnswer, type PeerRequest, type Report } from '../../fleet/protocol.js';
import { LEVEL_WORDS, type PeerReply, type OwnerPeersView, type AdminPeersView, type PageIn, type PeerRequestWords } from '../rows.js';
import { adminRequests, wordsOf } from '../peerRequestViews.js';
import { clampPage } from './people.js';
import { dropPinsOf, inSavepoint } from './chatPins.js';

/** A message whose agent the server no longer holds; a person's end (`person:<id>`) is never a session. */
const ORPHAN_WHERE = "(substr(from_session, 1, 7) <> 'person:' AND from_session NOT IN (SELECT id FROM sessions)) OR (substr(to_session, 1, 7) <> 'person:' AND to_session NOT IN (SELECT id FROM sessions))";

export class PeerService {
  readonly settings: PeerSettings;
  readonly rights: PeerRights;
  readonly messages: PeerMessages;
  /** Replaced by the routes, so a right's event reaches the logs. */
  onRights: (t: RightsTrail, machine: MachineName) => void = () => {};
  /** Replaced by the routes, so a message's event reaches the logs. */
  onMessage: (t: MessageTrail, machine: MachineName) => void = () => {};
  /** Replaced by the routes: runs `fn` with `src` as the address the log rows it causes name. */
  withSource: <T>(src: string, fn: () => T) => T = (_src, fn) => fn();

  constructor(
    private readonly db: DatabaseSync,
    readonly reporters: PeerReporterLookup,
    private readonly now: () => number = Date.now,
    /** The Admin's `peer-messaging` flag. */
    readonly flagOn: () => boolean = () => false,
  ) {
    this.settings = new PeerSettings(db);
    this.rights = new PeerRights(db, reporters, now, (t) => this.onRights(t, this.machineOf));
    this.messages = new PeerMessages(
      db,
      {
        effective: (from, to) => this.rights.effective(from, to),
        effectiveMany: (links) => this.rights.effectiveMany(links),
        limits: (ownerId) => this.rights.limits(ownerId, this.settings.limits()),
        limitsMany: (ownerIds) => this.rights.limitsMany(ownerIds, this.settings.limits()),
        personLink: (k, t) => this.rights.personLink(k, t),
        openMessageRequest: (input) => this.rights.openMessageRequest(input),
        closeMessageRequest: (id, outcome) => this.rights.closeMessageRequest(id, outcome),
      },
      reporters,
      now,
      (t) => this.onMessage(t, this.machineOf),
    );
  }

  /** A reporter's machine name, read at once from the table, for a trail handler that names machines in its log line. */
  private readonly machineOf: MachineName = (key) => this.reporters.get(key)?.machine ?? key;

  /** After every accepted report from a reporter the server recorded (not the simulator, not settings hooks). */
  note(sessionId: string, reporterKey: string, owner: string, ownerId: number | null, report: Report): void {
    const s = report.session;
    this.messages.note({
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
  reply(sessionId: string, on: boolean): PeerReply {
    const o = on ? this.messages.live(sessionId) : null;
    if (!o) return { peers: false, peerDeliveries: [], peerRequests: [] };
    const requests = this.rights.openRequests(o.ownerId, o.reporterKey).slice(0, PEER_LIMITS.requests);
    return { peers: true, peerDeliveries: this.messages.deliveriesFor(sessionId, takesMessages(o)), peerRequests: requests.map((r) => this.requestView(r)) };
  }

  /**
   * `reply` with the routes' gate worked out here, in the same step as the reply: the orchestrator is live with the `peers`
   * option on and its reporter is a person's. `allowed` is authentication, the flag, and a person's credential.
   */
  replyFor(sessionId: string, allowed: boolean): PeerReply {
    const o = this.messages.live(sessionId);
    const ref = o ? this.reporters.get(o.reporterKey) : null;
    return this.reply(sessionId, allowed && o?.peers === true && !!ref && !ref.adminSecret);
  }

  /** A request as the owner's sessions and My reporters show it: machines by name, and a message's text for its approval. */
  requestView(r: PeerRequestRow): PeerRequest {
    // A person's end of a link (#1034) is not a machine: it reads "Podium Chat".
    const machine = (key: string) => (isPersonKey(key) ? 'Podium Chat' : (this.reporters.get(key)?.machine ?? key));
    const m = r.messageId ? this.messages.message(r.messageId) : null;
    return {
      id: r.id,
      kind: r.kind,
      at: r.createdAt,
      from: { machine: machine(r.fromKey), name: m?.fromName ?? (r.kind === 'access' ? r.by : null) },
      to: { machine: machine(r.toKey), name: m?.toName ?? null },
      level: r.level,
      by: r.by,
      reason: r.reason,
      text: m?.text ?? null,
    };
  }

  /** A request as the owner's read lists it: `requestView`, plus both reporters by key and the message it is about. */
  ownerRequestView(r: PeerRequestRow): OwnerRequestView {
    return { ...this.requestView(r), fromKey: r.fromKey, toKey: r.toKey, messageId: r.messageId, fromPerson: isPersonKey(r.fromKey) };
  }

  /** The owner's defaults, checked against the Admin's limits as they are in the same step, so a limit the Admin just lowered holds. */
  setDefaults(ownerId: number, patch: Record<string, unknown>, actor: Actor): ReturnType<PeerRights['setDefaults']> {
    return this.rights.setDefaults(ownerId, patch, this.settings.limits(), actor);
  }

  /**
   * The owner answers a request, from the browser or a session. A message's answer delivers or declines it; an access
   * request's answer reaches the orchestrator that asked as a notice. Either way it closes everywhere at once.
   */
  answer(id: string, ownerId: number, answer: PeerAnswer, actor: Actor): AnswerOutcome | Refusal {
    const out = this.rights.answer(id, ownerId, answer, actor);
    if (!out.ok) return out;
    if ('message' in out) {
      if (out.message.deliver) {
        this.messages.approve(out.message.id, actor);
        // Allowing a person's first message opens the link, so what they write next goes through without asking again (#1034).
        if (isPersonKey(out.request.fromKey)) this.rights.setPersonLink(out.request.fromKey, out.request.toKey, 'allow', actor);
      } else this.messages.decline(out.message.id, actor);
      return out;
    }
    const r = out.request;
    if (r.kind === 'access' && r.fromSession) {
      const to = this.reporters.get(r.toKey)?.machine ?? r.toKey;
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
  answerPaused(id: string, ownerId: number, answer: PeerAnswer, actor: Actor): { out: AnswerOutcome | Refusal; paused: boolean } {
    const out = this.answer(id, ownerId, answer, actor);
    const paused = out.ok && 'message' in out && out.message.deliver && this.rights.effective(out.request.fromKey, out.request.toKey).paused;
    return { out, paused };
  }

  /** What My reporters (GET /respond/peers) shows of one owner, read in one step. */
  ownerView(ownerId: number, now: number): OwnerPeersView {
    const server = this.settings.limits();
    return {
      serverStartedAt: this.reporters.startedAt,
      reporters: this.reporters.ofOwnerSeen(ownerId, now).filter((r) => !r.adminSecret),
      rights: this.rights.rightsOf(ownerId),
      defaults: this.rights.defaults(ownerId),
      limits: { server, effective: this.rights.limits(ownerId, server) },
      requests: this.rights.openRequests(ownerId).map((r) => this.ownerRequestView(r)),
    };
  }

  /**
   * Admin > Reporters > a reporter (#347), or null for an unknown key. The stored rights and requests of every pair of the
   * owner's reporters, not only this one's: the page's Grid draws them all, in one read (#416). The effective levels are
   * this reporter's pairs only, for Pause all links: working them out for every pair would cost a few queries per pair on
   * each poll, and the Grid reads levels from the rights.
   */
  adminView(key: string, page: Partial<PageIn> = {}): AdminPeersView | null {
    const ref = this.reporters.get(key);
    if (!ref) return null;
    const owner = ref.ownerId;
    const mine = owner !== null && !ref.adminSecret ? this.reporters.ofOwner(ref.ownerId).filter((r) => !r.adminSecret) : [];
    const keys = new Set(mine.map((r) => r.key));
    return {
      reporter: ref,
      peers: mine,
      trust: owner !== null && mine.length ? this.rights.defaults(owner).trust : false,
      rights: owner !== null ? this.rights.rightsOf(owner).filter((r) => keys.has(r.from) && keys.has(r.to)) : [],
      effective: mine.flatMap((o) => [
        { from: ref.key, to: o.key, ...this.rights.effective(ref.key, o.key) },
        ...(o.key === ref.key ? [] : [{ from: o.key, to: ref.key, ...this.rights.effective(o.key, ref.key) }]),
      ]),
      ...adminRequests(mine.length && owner !== null ? this.rights.openRequests(owner).filter((r) => keys.has(r.fromKey) && keys.has(r.toKey)).map((r) => this.ownerRequestView(r)) : [], clampPage(page)),
    };
  }

  /** One request with its words (#1389), or null. The Admin's read route records and tells the person before it answers any of it. */
  requestWords(id: string): PeerRequestWords | null {
    const r = this.rights.getRequest(id);
    return r ? wordsOf(r, this.ownerRequestView(r), r.messageId ? this.messages.message(r.messageId) : null) : null;
  }

  /** Removes a link, and drops what still waits on it. */
  removeLink(ownerId: number | null, a: string, b: string, actor: Actor): { ok: true } | Refusal {
    const out = this.rights.removeLink(ownerId, a, b, actor);
    if (out.ok) this.messages.linkRemoved(a, b);
    return out;
  }

  /** Opens, pauses, resumes or removes a person's link to another person's agent's reporter (#1034). A removal drops what still waits on it. */
  setPersonLink(personKey: string, toKey: string, op: PersonLinkOp, actor: Actor, pausedBy?: LinkPauser): { ok: true; right: RightRow | null } | Refusal {
    const out = this.rights.setPersonLink(personKey, toKey, op, actor, pausedBy);
    if (out.ok && op === 'remove') this.messages.linkRemoved(personKey, toKey);
    return out;
  }

  ended(sessionId: string): void {
    this.messages.ended(sessionId);
  }

  deleted(sessionIds: string[]): void {
    if (sessionIds.length) this.messages.deleted(sessionIds);
  }

  /** The flag went off: every held message is dropped. */
  dropAll(): void {
    this.messages.dropAll();
  }

  /**
   * The hourly sweep: conversations quiet for the Admin's period, closed requests past it, and messages whose session
   * the server no longer holds (sessions are deleted 30 days after they end).
   */
  retain(): { messages: number; requests: number } {
    const cutoff = this.now() - this.settings.retainMs();
    const quiet = this.messages.retain(cutoff);
    // A person's end of a conversation (`person:<id>`, #1034) is not a session, so only a missing agent makes a message an orphan. Its pins go with it, since no one can read it again (#1036).
    const orphans = inSavepoint(this.db, 'retain_orphans', () => {
      dropPinsOf(this.db, 'peer_messages', ORPHAN_WHERE);
      return Number(this.db.prepare(`DELETE FROM peer_messages WHERE ${ORPHAN_WHERE}`).run().changes);
    });
    return { messages: quiet + orphans, requests: this.rights.retain(cutoff) };
  }
}
