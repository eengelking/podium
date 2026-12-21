// What a project's list in My memories needs beyond a stored row (#1674, mockup/podium-align-my-memories.html section 8): whether the memory is the reader's own, whether anyone voted it down, whether a change to it waits for a
// maintainer, and the line of the text a search word was found in. All of it comes from the store's own methods, so no adapter changes, and none of it holds a memory's text but the one line the search shows to its reader.
import type { AuditedBrain } from '../brain/memoryLog.js';
import type { ListedMemory } from '../storage/brainRows.js';

/** The most memories one list answers with. A person's project holds far fewer; a bigger one is answered in part and says so. */
const LIST_ALL_MAX = 1000;
const PAGE = 100;
/** How many memories' vote histories are read at once. */
const AT_ONCE = 25;
/** How many memories' flags are read at once. */
const FLAGS_AT_ONCE = 200;
/** The characters of the text shown before and after a word found only there. */
const SNIP_BEFORE = 50;
const SNIP_AFTER = 70;

export interface ListedExtra {
  /** The reader wrote it: their own personal memory, or a project memory they or their agent wrote. */
  mine: boolean;
  /** At least one person's vote on it is a down vote (wrong, outdated or unsafe) and is not withdrawn. */
  votedDown: boolean;
  /** A project memory with an open request to change or remove it, which its maintainers have not decided. */
  changeWaiting: boolean;
  /** The reader has a flag on it (#1675), for "Clear my flag" in the row's menu. */
  myFlag: boolean;
}

/** Every memory the query reads, a hundred at a time, up to `LIST_ALL_MAX`. */
export async function allListed(brain: AuditedBrain, reader: Parameters<AuditedBrain['listReadable']>[0], query: Parameters<AuditedBrain['listReadable']>[1], weightOf: (id: string) => number): Promise<{ total: number; rows: ListedMemory[] }> {
  const rows: ListedMemory[] = [];
  let total = 0;
  for (let page = 1; rows.length < LIST_ALL_MAX; page++) {
    const got = await brain.listReadable(reader, query, { page, pageSize: PAGE }, weightOf);
    total = got.total;
    rows.push(...got.rows);
    if (got.rows.length === 0 || rows.length >= got.total) break;
  }
  return { total, rows: rows.slice(0, LIST_ALL_MAX) };
}

/** True when the memory's vote events leave at least one vote that is a down vote: each vote's last event decides, so a withdrawn vote and a vote changed to up do not count. */
export const hasDownVote = (events: { voteId: string; event: string; reason: string }[]): boolean => {
  const last = new Map<string, { event: string; reason: string }>();
  for (const e of events) last.set(e.voteId, e);
  return [...last.values()].some((e) => e.event !== 'withdrawn' && e.reason !== 'up');
};

/** The votes that stand, from a memory's vote events (#1675): each vote's last event decides, so a vote that was changed counts once and a withdrawn one not at all. `up` is the up votes and `down` every other reason. */
export const standingVotes = (events: { voteId: string; event: string; reason: string }[]): { up: number; down: number; count: number } => {
  const last = new Map<string, { event: string; reason: string }>();
  for (const e of events) last.set(e.voteId, e);
  const standing = [...last.values()].filter((e) => e.event !== 'withdrawn');
  const up = standing.filter((e) => e.reason === 'up').length;
  return { up, down: standing.length - up, count: standing.length };
};

/** The extras of each listed memory, for one reader. `personId` is who reads. */
export async function extrasOf(brain: AuditedBrain, personId: number, rows: readonly ListedMemory[]): Promise<Map<string, ListedExtra>> {
  const out = new Map<string, ListedExtra>();
  const projectIds = [...new Set(rows.flatMap((m) => (m.kind === 'project' && m.projectId !== null ? [m.projectId] : [])))];
  const waiting = new Set<string>();
  const mineRequests = new Set<string>();
  for (const projectId of projectIds) {
    for (let page = 1; page <= 10; page++) {
      const got = await brain.listRequests({ projectId, states: ['open'] }, { page, pageSize: PAGE });
      for (const r of got.rows) if (r.memoryId !== null && (r.action === 'update' || r.action === 'remove')) waiting.add(r.memoryId);
      if (got.rows.length === 0 || page * PAGE >= got.total) break;
    }
    for (let page = 1; page <= 10; page++) {
      const got = await brain.listRequests({ projectId, requesterId: personId, states: ['approved'] }, { page, pageSize: PAGE });
      for (const r of got.rows) mineRequests.add(r.id);
      if (got.rows.length === 0 || page * PAGE >= got.total) break;
    }
  }
  const down = new Map<string, boolean>();
  for (let i = 0; i < rows.length; i += AT_ONCE) {
    await Promise.all(rows.slice(i, i + AT_ONCE).map(async (m) => down.set(m.id, hasDownVote((await brain.weightHistory(m.id)).events))));
  }
  // The memories the reader flagged, from one batched read of the flags of the flagged rows, so a list of a thousand asks nothing per row.
  const flagged = new Set<string>();
  const withFlags = rows.filter((m) => m.flaggers > 0).map((m) => m.id);
  for (let i = 0; i < withFlags.length; i += FLAGS_AT_ONCE) for (const f of await brain.flaggersOf(withFlags.slice(i, i + FLAGS_AT_ONCE))) if (f.personId === personId) flagged.add(f.memoryId);
  for (const m of rows) {
    const mine = m.kind === 'personal' ? m.ownerId === personId : m.writtenBy === `person:${personId}` || (m.writtenBy.startsWith('request:') && mineRequests.has(m.writtenBy.slice('request:'.length)));
    out.set(m.id, { mine, votedDown: down.get(m.id) ?? false, changeWaiting: m.kind === 'project' && waiting.has(m.id), myFlag: flagged.has(m.id) });
  }
  return out;
}

/** A line of the text around the first search word that the name, description, tags and type do not hold, so a match only in the text can be seen. Empty when there is none. */
export function snippetOf(row: { name: string; description: string; tags: string[]; type: string }, body: string, words: readonly string[]): string {
  const head = `${row.name} ${row.description} ${row.tags.join(' ')} ${row.type}`.toLowerCase();
  const word = words.map((w) => w.toLowerCase()).find((w) => w !== '' && !head.includes(w));
  if (word === undefined) return '';
  const text = body.replace(/\s+/g, ' ');
  const at = text.toLowerCase().indexOf(word);
  if (at < 0) return '';
  const from = Math.max(0, at - SNIP_BEFORE);
  const to = Math.min(text.length, at + word.length + SNIP_AFTER);
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}
