// The peer store on MariaDB (#823): the SQLite store's logic over `MariaDbConn`. Each storage-touching method is one transaction, so a
// rights check and the insert it allows, an answer and the delivery it causes, or a retention pass cannot be split by another
// task. The gate in `MariaDbConn.tx` takes transactions one at a time, as the SQLite lock took steps. Only a read of the live directory
// (`messages.live`) answers at once: it is memory.
import type { PeerStoreApi, PeerStoreOptions, AsyncPeerReporterLookup } from '../types.js';
import type { MariaDbConn } from './conn.js';
import { MariaPeerService } from './peerService.js';
import { mariaPeerLookup } from './peerLookup.js';
import { REPORTING_MS } from '../rows.js';

/** `reportingMs` is the storage's reporting threshold (#1623), so a person's own reporters show the state the Admin's list does. */
export const mariaPeers = (db: MariaDbConn, opts: PeerStoreOptions, reportingMs: number = REPORTING_MS): PeerStoreApi => peerStoreOver(db, mariaPeerLookup(db, opts.startedAt, reportingMs), opts);

/** The store over a given reporter lookup (the tests pass a hand-written one). */
export function peerStoreOver(db: MariaDbConn, lookup: AsyncPeerReporterLookup, opts: PeerStoreOptions): PeerStoreApi {
  const svc = new MariaPeerService(db, lookup, opts.now, opts.flagOn);
  const step = <T>(fn: () => Promise<T>): Promise<T> => db.tx(fn);
  /** Each named method of `target` as one step, so calls are served in the order they were asked for, as the SQLite lock served them. */
  const stepped = <T extends object, K extends keyof T>(target: T, names: readonly K[]): Pick<T, K> => {
    const out: Record<string, unknown> = {};
    for (const name of names) {
      const fn = target[name] as unknown as (...a: unknown[]) => Promise<unknown>;
      out[name as string] = (...args: unknown[]) => step(() => fn.apply(target, args));
    }
    return out as Pick<T, K>;
  };
  return {
    reporters: lookup,
    flagOn: () => svc.flagOn(),
    get onRights() {
      return svc.onRights;
    },
    set onRights(f) {
      svc.onRights = f;
    },
    get onMessage() {
      return svc.onMessage;
    },
    set onMessage(f) {
      svc.onMessage = f;
    },
    withSource: (_src, fn) => fn(),
    settings: stepped(svc.settings, ['get', 'set', 'limits', 'retainMs']),
    rights: stepped(svc.rights, ['effective', 'rightsOf', 'defaults', 'limits', 'setRight', 'pauseLink', 'pauseReporter', 'personLink', 'propose', 'requestAccess', 'openRequests']),
    messages: {
      live: (sessionId) => svc.messages.live(sessionId),
      ...stepped(svc.messages, ['list', 'message', 'send', 'result', 'conversations', 'conversation', 'conversationOf', 'conversationPairs', 'conversationCounts', 'sendFromPerson', 'sendAcross', 'page', 'threadPage', 'replyCounts', 'editMessage', 'deleteMessage', 'deleteConversation', 'ownerConversations', 'hideConversation', 'showConversation', 'purgeHidden']),
      // Memory only, so it answers at once; the interface is async like the rest.
      notice: async (sessionId, text) => svc.messages.notice(sessionId, text),
    },
    note: (sessionId, reporterKey, owner, ownerId, report) => step(() => svc.note(sessionId, reporterKey, owner, ownerId, report)),
    replyFor: (sessionId, allowed) => step(() => svc.replyFor(sessionId, allowed)),
    answer: (id, ownerId, answer, actor) => step(() => svc.answer(id, ownerId, answer, actor)),
    answerPaused: (id, ownerId, answer, actor) => step(() => svc.answerPaused(id, ownerId, answer, actor)),
    removeLink: (ownerId, a, b, actor) => step(() => svc.removeLink(ownerId, a, b, actor)),
    setPersonLink: (personKey, toKey, op, actor, pausedBy) => step(() => svc.setPersonLink(personKey, toKey, op, actor, pausedBy)),
    setDefaults: (ownerId, patch, actor) => step(() => svc.setDefaults(ownerId, patch, actor)),
    ownerView: (ownerId, now) => step(() => svc.ownerView(ownerId, now)),
    adminView: (key, page) => step(() => svc.adminView(key, page)),
    requestWords: (id) => step(() => svc.requestWords(id)),
    ended: (sessionId) => step(() => svc.ended(sessionId)),
    deleted: (sessionIds) => step(() => svc.deleted(sessionIds)),
    dropAll: () => step(() => svc.dropAll()),
    retain: () => step(() => svc.retain()),
  };
}
