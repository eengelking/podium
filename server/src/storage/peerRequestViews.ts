// What an Admin gets of the requests between a person's own reporters (#1389), the same in every adapter and with no SQL. The list holds no words, only whether there
// are any; the words of one request are a read of their own, which the route records and tells the person before it answers (PROJECT.md "An Admin Never Reads in Silence").
import { isPersonKey, type OwnerRequestView, type PeerRequestRow, type MessageRow } from '../fleet/peerTypes.js';
import { isPersonId } from '../fleet/chatTypes.js';
import type { AdminRequestRow, PageIn, Paged, PeerRequestWords } from './rows.js';

/** A request without its words: a held message's text and an agent's reason are left behind, and only their presence is said. */
function listed(v: OwnerRequestView): AdminRequestRow {
  const words = v.kind === 'message' ? v.text : v.kind === 'access' ? v.reason : null;
  return { id: v.id, kind: v.kind, at: v.at, from: v.from, to: v.to, fromKey: v.fromKey, toKey: v.toKey, level: v.level, by: v.by, hasWords: !!words };
}

/** The requests of Admin > Reporters, newest first: one page of them all, and every proposal (which holds no words) for the Grid and Board. `views` is oldest first. */
export function adminRequests(views: OwnerRequestView[], { page, pageSize }: PageIn): { requests: Paged<AdminRequestRow>; proposals: AdminRequestRow[] } {
  const all = views.map(listed).reverse();
  const start = (page - 1) * pageSize;
  return { requests: { total: all.length, page, pageSize, rows: all.slice(start, start + pageSize) }, proposals: all.filter((r) => r.kind === 'proposal') };
}

/** One request with its words, from the request, its view and the message it is about (null when it has none, or when the message is gone). */
export function wordsOf(r: PeerRequestRow, v: OwnerRequestView, m: MessageRow | null): PeerRequestWords {
  return {
    id: r.id,
    kind: r.kind,
    ownerId: r.ownerId,
    owner: r.owner,
    closed: r.closedAt !== null,
    // A person's message to an agent holds two people's content, and is read in Chat only (#1051).
    fromPerson: isPersonKey(r.fromKey) || (!!m && (m.author === 'person' || isPersonId(m.fromSession) || isPersonId(m.toSession))),
    from: v.from,
    to: v.to,
    level: r.level,
    fromSessionId: m?.fromSession ?? null,
    toSessionId: m?.toSession ?? null,
    text: (r.kind === 'message' ? m?.text : r.kind === 'access' ? r.reason : null) || null,
  };
}
