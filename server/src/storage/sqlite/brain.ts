// The queries of the memory store (#1397) on SQLite. The logic is `brainStoreOver` in `../brainStore.ts`; this is one statement for each of its queries, each run under the connection's lock, and a
// transaction that holds the lock for its callback as `Storage.tx` does. A list of ids to delete is at most one batch long, so its placeholders are bounded.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { DbProjectNotice, BrainCoreDb, DbEdge, DbFilter, DbRequestFilter, DbList, DbLog, DbMemory, DbReference, DbRequest, DbResource, DbScope, DbUseDay, DbVisit, DbVersion, DbVersionAuthor, DbVote, DbVoteEvent, DbWeight, DbQuery } from '../brainStore.js';

const MEMORY = `id, kind, owner_id, project_id, type, state, version_id, written_by, written_by_name, approved_by, approved_at, source_memory, source_version, created_at, updated_at, last_used,
  trashed_at, trashed_by, trashed_by_name, trashed_from, deleted_at, deleted_by, deleted_by_name, delete_reason, rev, last_change, versions_checked_at, checked_at, checked_by, checked_by_name, pinned_at, trash_reason,
  source_message, source_thread, source_at, source_removed_at, pin_message, share_thread, requested_by`;
const VERSION = 'id, memory_id, parent_id, parent2_id, author_kind, author_id, author_name, asked_by, approved_by, t, hash, type, name, description, body';
const LOG_COLUMNS = 't, act, memory_id, owner_id, project_id, person_id, agent_id, agent_name, session_id, loaded, query_text, memory_name, request_id, detail_json';
const VOTE = 'memory_id, person_id, vote_id, agent_id, reason, amount, t';
const WEIGHT_SETTINGS_KEY = 'brain_weight';
const LIMITS_SETTINGS_KEY = 'brain_limits';
const REQUEST = 'id, action, memory_id, project_id, requester_id, requester_name, base_version, content_json, state, created_at, decided_at, decided_by, source_memory, target_memory, link_kind, outcome_seen_at, decision_reason, request_reason, memory_name, requested_by_agent, requested_by_agent_name, decided_by_agent, decided_by_agent_name';
/** A project memory is not hidden: it has fewer flaggers than the limit (#1404). Binds the limit once. Other kinds are never hidden. */
const notHidden = (a: string): string => `(${a}.kind <> 'project' OR (SELECT COUNT(*) FROM brain_flags f WHERE f.memory_id = ${a}.id) < ?)`;
/** The WHERE of a list of requests, on `brain_requests`, and the values it binds. */
function requestWhere(f: DbRequestFilter): { sql: string; args: SQLInputValue[] } {
  const terms: string[] = ['1 = 1'];
  const args: SQLInputValue[] = [];
  if (f.project_id !== undefined) (terms.push('project_id = ?'), args.push(f.project_id));
  if (f.requester_id !== undefined) (terms.push('requester_id = ?'), args.push(f.requester_id));
  if (f.states.length > 0) (terms.push(`state IN (${f.states.map(() => '?').join(', ')})`), args.push(...f.states));
  return { sql: terms.join(' AND '), args };
}
const OUTCOME_WHERE = "requester_id = ? AND state IN ('approved', 'rejected', 'stale') AND outcome_seen_at IS NULL";

/** The WHERE of a filter of memories and the values it binds. */
function where(f: DbFilter): { sql: string; args: SQLInputValue[] } {
  const terms: string[] = [`state IN (${f.states.map(() => '?').join(', ')})`];
  const args: SQLInputValue[] = [...f.states];
  if (f.kind !== undefined) (terms.push('kind = ?'), args.push(f.kind));
  if (f.owner_id !== undefined) (terms.push('owner_id = ?'), args.push(f.owner_id));
  if (f.project_id !== undefined) (terms.push('project_id = ?'), args.push(f.project_id));
  return { sql: terms.join(' AND '), args };
}

const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** The WHERE of the memories a reader may read (SPEC 13.3), on `brain_memories` as `m`, and the values it binds: their own personal ones, and the project memories of the projects they are a member of. */
function scopeWhere(s: DbScope): { sql: string; args: SQLInputValue[] } {
  const mineOnly = s.console ? "(m.kind = 'personal' AND m.owner_id = ?)" : `(m.kind = 'personal' AND m.owner_id = ? AND (m.project_id IS NULL${s.project_id === null ? '' : ' OR m.project_id = ?'}))`;
  const args: SQLInputValue[] = [s.person_id];
  if (!s.console && s.project_id !== null) args.push(s.project_id);
  // A memory pinned in a person-to-person Direct Message is read by its current members, in the console only (#1515): never by an agent, so never by a session load or a sync.
  const shared = s.console && s.shared_threads.length > 0;
  const own = shared ? `(${mineOnly} OR (m.kind = 'personal' AND m.share_thread IN (${marks(s.shared_threads.length)})))` : mineOnly;
  if (shared) args.push(...s.shared_threads);
  if (s.member_of.length === 0) return { sql: own, args };
  // A hidden memory is read only by those who maintain its project (#1404).
  const mine = s.maintainer_of.length === 0 ? '' : `m.project_id IN (${marks(s.maintainer_of.length)}) OR `;
  return {
    sql: `(${own} OR (m.kind = 'project' AND m.project_id IN (${marks(s.member_of.length)}) AND (${mine}(SELECT COUNT(*) FROM brain_flags f WHERE f.memory_id = m.id) < ?)))`,
    args: [...args, ...s.member_of, ...s.maintainer_of, s.hide_at],
  };
}

/** True for a memory that is the person's to retag (`tagTable`): their own personal one, or a project memory of a project they maintain that they wrote first, directly or through their approved request. */
function mineWhere(s: DbScope): { sql: string; args: SQLInputValue[] } {
  const own = "(m.kind = 'personal' AND m.owner_id = ?)";
  if (s.maintainer_of.length === 0) return { sql: own, args: [s.person_id] };
  const me = `person:${s.person_id}`;
  return {
    sql: `(${own} OR (m.kind = 'project' AND m.project_id IN (${marks(s.maintainer_of.length)}) AND (m.written_by = ? OR m.requested_by = ?)))`,
    args: [s.person_id, ...s.maintainer_of, me, me],
  };
}

/** The WHERE of a console list (#1402): the memories the scope may read, with the list's states and filters, on `brain_memories` as `m`, and the values it binds. */
function listWhere(q: DbList): { sql: string; args: SQLInputValue[] } {
  const s = scopeWhere(q.scope);
  const terms: string[] = [`m.state IN (${marks(q.states.length)})`, s.sql];
  const args: SQLInputValue[] = [...q.states, ...s.args];
  if (q.kind !== undefined) (terms.push('m.kind = ?'), args.push(q.kind));
  if (q.project_id === null) terms.push('m.project_id IS NULL');
  else if (q.project_id !== undefined) (terms.push('m.project_id = ?'), args.push(q.project_id));
  if (q.type !== undefined) (terms.push('m.type = ?'), args.push(q.type));
  if (q.tag !== undefined) (terms.push('EXISTS (SELECT 1 FROM brain_version_tags t WHERE t.version_id = m.version_id AND t.tag = ?)'), args.push(q.tag));
  if (q.ids !== undefined) (terms.push(`m.id IN (${marks(q.ids.length)})`), args.push(...q.ids));
  return { sql: terms.join(' AND '), args };
}

/** Pinned first (the later pin first), then the sort's time newest first with a null last, then the later insertion first. */
const LIST_ORDER: Record<DbList['sort'], string> = {
  changed: 'm.updated_at DESC',
  created: 'm.created_at DESC',
  used: 'CASE WHEN m.last_used IS NULL THEN 1 ELSE 0 END, m.last_used DESC, m.updated_at DESC',
  trashed: 'CASE WHEN m.trashed_at IS NULL THEN 1 ELSE 0 END, m.trashed_at DESC',
};
const listOrder = (sort: DbList['sort']): string => `CASE WHEN m.pinned_at IS NULL THEN 1 ELSE 0 END, m.pinned_at DESC, ${LIST_ORDER[sort]}, m.seq DESC`;

export function sqliteBrainDb(db: DatabaseSync, lock: AsyncLock): BrainCoreDb {
  const get = <T>(sql: string, ...args: SQLInputValue[]): Promise<T | undefined> => lock.run(() => db.prepare(sql).get(...args) as unknown as T | undefined);
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
  const idList = (rows: { id: string }[]): string[] => rows.map((r) => r.id);
  return {
    tx: (fn) =>
      lock.inside()
        ? fn()
        : lock.run(async () => {
            db.exec('BEGIN');
            try {
              const out = await fn();
              db.exec('COMMIT');
              return out;
            } catch (err) {
              db.exec('ROLLBACK');
              throw err;
            }
          }),
    insertMemoryRow: async (m) =>
      void (await run(
        `INSERT INTO brain_memories (${MEMORY}) VALUES (${marks(39)})`,
        m.id, m.kind, m.owner_id, m.project_id, m.type, m.state, m.version_id, m.written_by, m.written_by_name, m.approved_by, m.approved_at, m.source_memory, m.source_version, m.created_at, m.updated_at,
        m.last_used, m.trashed_at, m.trashed_by, m.trashed_by_name, m.trashed_from, m.deleted_at, m.deleted_by, m.deleted_by_name, m.delete_reason, m.rev, m.last_change, m.versions_checked_at, m.checked_at, m.checked_by, m.checked_by_name, m.pinned_at, m.trash_reason,
        m.source_message, m.source_thread, m.source_at, m.source_removed_at, m.pin_message, m.share_thread, m.requested_by,
      )),
    updateMemoryRow: async (m) =>
      void (await run(
        `UPDATE brain_memories SET kind = ?, owner_id = ?, project_id = ?, type = ?, state = ?, version_id = ?, written_by = ?, written_by_name = ?, approved_by = ?, approved_at = ?, source_memory = ?, source_version = ?,
          created_at = ?, updated_at = ?, last_used = ?, trashed_at = ?, trashed_by = ?, trashed_by_name = ?, trashed_from = ?, deleted_at = ?, deleted_by = ?, deleted_by_name = ?, delete_reason = ?, rev = ?, last_change = ?,
          versions_checked_at = ?, checked_at = ?, checked_by = ?, checked_by_name = ?, pinned_at = ?, trash_reason = ?,
          source_message = ?, source_thread = ?, source_at = ?, source_removed_at = ?, pin_message = ?, share_thread = ? WHERE id = ?`,
        m.kind, m.owner_id, m.project_id, m.type, m.state, m.version_id, m.written_by, m.written_by_name, m.approved_by, m.approved_at, m.source_memory, m.source_version, m.created_at, m.updated_at, m.last_used,
        m.trashed_at, m.trashed_by, m.trashed_by_name, m.trashed_from, m.deleted_at, m.deleted_by, m.deleted_by_name, m.delete_reason, m.rev, m.last_change, m.versions_checked_at, m.checked_at, m.checked_by, m.checked_by_name, m.pinned_at, m.trash_reason,
        m.source_message, m.source_thread, m.source_at, m.source_removed_at, m.pin_message, m.share_thread, m.id,
      )),
    setLastUsed: async (id, at) => void (await run("UPDATE brain_memories SET last_used = ? WHERE id = ? AND state <> 'deleted'", at, id)),
    deleteMemoryRow: async (id) => void (await run('DELETE FROM brain_memories WHERE id = ?', id)),
    memoryRow: (id) => get<DbMemory>(`SELECT ${MEMORY} FROM brain_memories WHERE id = ?`, id),
    memoryRows: (f, limit, offset) => {
      const w = where(f);
      return lock.run(() => db.prepare(`SELECT ${MEMORY} FROM brain_memories WHERE ${w.sql} ORDER BY updated_at DESC, seq DESC LIMIT ? OFFSET ?`).all(...w.args, limit, offset) as unknown as DbMemory[]);
    },
    countMemoryRows: async (f) => {
      const w = where(f);
      return Number((await get<{ n: number }>(`SELECT COUNT(*) AS n FROM brain_memories WHERE ${w.sql}`, ...w.args))?.n ?? 0);
    },
    listRows: (q, limit, offset) => {
      const w = listWhere(q);
      return lock.run(() => db.prepare(`SELECT ${MEMORY} FROM brain_memories m WHERE ${w.sql} ORDER BY ${listOrder(q.sort)} LIMIT ? OFFSET ?`).all(...w.args, limit, offset) as unknown as DbMemory[]);
    },
    countListRows: async (q) => {
      const w = listWhere(q);
      return Number((await get<{ n: number }>(`SELECT COUNT(*) AS n FROM brain_memories m WHERE ${w.sql}`, ...w.args))?.n ?? 0);
    },
    sumListBodyChars: async (q) => {
      const w = listWhere(q);
      return Number((await get<{ n: number }>(`SELECT COALESCE(SUM(LENGTH(v.body)), 0) AS n FROM brain_memories m JOIN brain_versions v ON v.id = m.version_id WHERE ${w.sql}`, ...w.args))?.n ?? 0);
    },
    insertVersionRow: async (v) =>
      void (await run(
        `INSERT INTO brain_versions (${VERSION}) VALUES (${marks(15)})`,
        v.id, v.memory_id, v.parent_id, v.parent2_id, v.author_kind, v.author_id, v.author_name, v.asked_by, v.approved_by, v.t, v.hash, v.type, v.name, v.description, v.body,
      )),
    insertTagRow: async (versionId, tag) => void (await run('INSERT INTO brain_version_tags (version_id, tag) VALUES (?, ?)', versionId, tag)),
    insertReferenceRow: async (r) => void (await run('INSERT INTO brain_version_refs (version_id, pos, kind, value) VALUES (?, ?, ?, ?)', r.version_id, r.pos, r.kind, r.value)),
    insertResourceRow: async (r) => void (await run('INSERT INTO brain_resources (version_id, id, pos, name, description, content) VALUES (?, ?, ?, ?, ?, ?)', r.version_id, r.id, r.pos, r.name, r.description, r.content)),
    versionRow: (id) => get<DbVersion>(`SELECT ${VERSION} FROM brain_versions WHERE id = ?`, id),
    versionRows: (memoryId) => lock.run(() => db.prepare(`SELECT ${VERSION} FROM brain_versions WHERE memory_id = ? ORDER BY t DESC, seq DESC`).all(memoryId) as unknown as DbVersion[]),
    countVersionRows: async (memoryId) => Number((await get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_versions WHERE memory_id = ?', memoryId))?.n ?? 0),
    versionTimes: (memoryId) => lock.run(() => db.prepare('SELECT id, t FROM brain_versions WHERE memory_id = ? ORDER BY t DESC, seq DESC').all(memoryId) as unknown as { id: string; t: number }[]),
    versionTags: async (versionId) => (await lock.run(() => db.prepare('SELECT tag FROM brain_version_tags WHERE version_id = ? ORDER BY tag').all(versionId) as unknown as { tag: string }[])).map((r) => r.tag),
    versionReferences: (versionId) => lock.run(() => db.prepare('SELECT version_id, pos, kind, value FROM brain_version_refs WHERE version_id = ? ORDER BY pos').all(versionId) as unknown as DbReference[]),
    versionResources: (versionId) => lock.run(() => db.prepare('SELECT version_id, id, pos, name, description, content FROM brain_resources WHERE version_id = ? ORDER BY pos').all(versionId) as unknown as DbResource[]),
    deleteVersionRows: async (list) => void (await run(`DELETE FROM brain_versions WHERE id IN (${marks(list.length)})`, ...list)),
    deleteVersionsOf: (memoryId) => run('DELETE FROM brain_versions WHERE memory_id = ?', memoryId),
    insertRequestRow: async (r) =>
      void (await run(
        `INSERT INTO brain_requests (${REQUEST}) VALUES (${marks(23)})`,
        r.id, r.action, r.memory_id, r.project_id, r.requester_id, r.requester_name, r.base_version, r.content_json, r.state, r.created_at, r.decided_at, r.decided_by, r.source_memory, r.target_memory, r.link_kind, r.outcome_seen_at, r.decision_reason, r.request_reason, r.memory_name, r.requested_by_agent, r.requested_by_agent_name, r.decided_by_agent, r.decided_by_agent_name,
      )),
    updateRequestRow: async (r) => void (await run('UPDATE brain_requests SET base_version = ?, content_json = ?, state = ?, decided_at = ?, decided_by = ?, outcome_seen_at = ?, decision_reason = ?, decided_by_agent = ?, decided_by_agent_name = ? WHERE id = ?', r.base_version, r.content_json, r.state, r.decided_at, r.decided_by, r.outcome_seen_at, r.decision_reason, r.decided_by_agent, r.decided_by_agent_name, r.id)),
    requestRow: (id) => get<DbRequest>(`SELECT ${REQUEST} FROM brain_requests WHERE id = ?`, id),
    requestRows: (memoryId) => lock.run(() => db.prepare(`SELECT ${REQUEST} FROM brain_requests WHERE memory_id = ? ORDER BY created_at, seq`).all(memoryId) as unknown as DbRequest[]),
    countOpenRequests: async (requesterId) => Number((await get<{ n: number }>("SELECT COUNT(*) AS n FROM brain_requests WHERE requester_id = ? AND state = 'open'", requesterId))?.n ?? 0),
    requestList: (f, limit, offset) => {
      const w = requestWhere(f);
      return lock.run(() => db.prepare(`SELECT ${REQUEST} FROM brain_requests WHERE ${w.sql} ORDER BY created_at DESC, seq DESC LIMIT ? OFFSET ?`).all(...w.args, limit, offset) as unknown as DbRequest[]);
    },
    countRequestList: async (f) => {
      const w = requestWhere(f);
      return Number((await get<{ n: number }>(`SELECT COUNT(*) AS n FROM brain_requests WHERE ${w.sql}`, ...w.args))?.n ?? 0);
    },
    unseenOutcomeRows: (requesterId, limit, offset) =>
      lock.run(() => db.prepare(`SELECT ${REQUEST} FROM brain_requests WHERE ${OUTCOME_WHERE} ORDER BY COALESCE(decided_at, 0) DESC, seq DESC LIMIT ? OFFSET ?`).all(requesterId, limit, offset) as unknown as DbRequest[]),
    countUnseenOutcomes: async (requesterId) => Number((await get<{ n: number }>(`SELECT COUNT(*) AS n FROM brain_requests WHERE ${OUTCOME_WHERE}`, requesterId))?.n ?? 0),
    // The text of a request about the memory, and of a copy made from it, goes, with the reason its requester typed (it may hold the text): a purge leaves none of it in a request, whatever its state.
    blankRequestsOf: async (memoryId) => {
      // How many held text: the proposed text or the reason the requester typed. The memory's name goes with them, from every request about it or copied from it.
      const n = Number((await get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_requests WHERE (memory_id = ? OR source_memory = ?) AND (content_json IS NOT NULL OR request_reason IS NOT NULL)', memoryId, memoryId))?.n ?? 0);
      await run('UPDATE brain_requests SET content_json = NULL, request_reason = NULL, memory_name = NULL WHERE (memory_id = ? OR source_memory = ?) AND (content_json IS NOT NULL OR request_reason IS NOT NULL OR memory_name IS NOT NULL)', memoryId, memoryId);
      return n;
    },
    deleteRequestsOf: async (memoryId) => void (await run('DELETE FROM brain_requests WHERE memory_id = ?', memoryId)),
    blankProposalsOf: async (memoryId) => void (await run("UPDATE brain_review_proposals SET content_json = NULL, reason = NULL, note = NULL, memory_name = NULL, state = CASE WHEN state = 'open' THEN 'stale' ELSE state END WHERE memory_id = ? OR target_memory = ?", memoryId, memoryId)),
    blankOffersOf: async (memoryId) => void (await run("UPDATE brain_offers SET content_json = NULL, state = CASE WHEN state IN ('open', 'blocked') THEN 'voided' ELSE state END WHERE memory_id = ?", memoryId)),
    decidedRequestIds: async (before, limit) =>
      idList(await lock.run(() => db.prepare("SELECT id FROM brain_requests WHERE state <> 'open' AND decided_at < ? ORDER BY seq LIMIT ?").all(before, limit) as unknown as { id: string }[])),
    deleteRequestRows: async (list) => void (await run(`DELETE FROM brain_requests WHERE id IN (${marks(list.length)})`, ...list)),
    insertEdgeRow: async (e) => void (await run('INSERT INTO brain_edges (id, kind, from_id, to_id, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)', e.id, e.kind, e.from_id, e.to_id, e.created_at, e.created_by)),
    edgeRow: (kind, fromId, toId) => get<DbEdge>('SELECT id, kind, from_id, to_id, created_at, created_by FROM brain_edges WHERE kind = ? AND from_id = ? AND to_id = ?', kind, fromId, toId),
    edgeRows: (memoryId) =>
      lock.run(
        () =>
          db
            .prepare(
              `SELECT e.id AS id, e.kind AS kind, e.from_id AS from_id, e.to_id AS to_id, e.created_at AS created_at, e.created_by AS created_by FROM brain_edges e
               JOIN brain_memories o ON o.id = CASE WHEN e.from_id = ? THEN e.to_id ELSE e.from_id END
               WHERE (e.from_id = ? OR e.to_id = ?) AND o.state IN ('active', 'flagged') ORDER BY e.created_at, e.seq`,
            )
            .all(memoryId, memoryId, memoryId) as unknown as DbEdge[],
      ),
    deleteEdgeRow: async (id) => (await run('DELETE FROM brain_edges WHERE id = ?', id)) > 0,
    deleteEdgesOf: async (memoryId) => void (await run('DELETE FROM brain_edges WHERE from_id = ? OR to_id = ?', memoryId, memoryId)),
    insertQueryRow: async (q) => void (await run('INSERT INTO brain_queries (id, owner_id, t, session_id, project_id, text, result_ids, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', q.id, q.owner_id, q.t, q.session_id, q.project_id, q.text, q.result_ids, q.ms)),
    countQueryRows: async (ownerId, sessionId) =>
      Number((await (sessionId === undefined ? get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_queries WHERE owner_id = ?', ownerId) : get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_queries WHERE owner_id = ? AND session_id = ?', ownerId, sessionId)))?.n ?? 0),
    queryRows: (ownerId, sessionId, limit, offset) =>
      lock.run(() =>
        (sessionId === undefined
          ? db.prepare('SELECT id, owner_id, t, session_id, project_id, text, result_ids, ms FROM brain_queries WHERE owner_id = ? ORDER BY t DESC, id DESC LIMIT ? OFFSET ?').all(ownerId, limit, offset)
          : db.prepare('SELECT id, owner_id, t, session_id, project_id, text, result_ids, ms FROM brain_queries WHERE owner_id = ? AND session_id = ? ORDER BY t DESC, id DESC LIMIT ? OFFSET ?').all(ownerId, sessionId, limit, offset)) as unknown as DbQuery[],
      ),
    queryIdsBefore: async (before, limit) => idList(await lock.run(() => db.prepare('SELECT id FROM brain_queries WHERE t < ? ORDER BY t, id LIMIT ?').all(before, limit) as unknown as { id: string }[])),
    deleteQueryRows: async (list) => void (await run(`DELETE FROM brain_queries WHERE id IN (${marks(list.length)})`, ...list)),
    insertChangeRow: async (c) => void (await run('INSERT INTO brain_changes (id, memory_id, t, kind, rev) VALUES (?, ?, ?, ?, ?)', c.id, c.memory_id, c.t, c.kind, c.rev)),
    changeRow: async (id) => (await get('SELECT 1 AS x FROM brain_changes WHERE id = ?', id)) !== undefined,
    changeIdsBefore: async (before, limit) => idList(await lock.run(() => db.prepare('SELECT id FROM brain_changes WHERE t < ? ORDER BY t, seq LIMIT ?').all(before, limit) as unknown as { id: string }[])),
    deleteChangeRows: async (list) => void (await run(`DELETE FROM brain_changes WHERE id IN (${marks(list.length)})`, ...list)),
    trashedIdsBefore: async (before, limit) =>
      idList(await lock.run(() => db.prepare("SELECT id FROM brain_memories WHERE state = 'trashed' AND trashed_at < ? ORDER BY seq LIMIT ?").all(before, limit) as unknown as { id: string }[])),
    tombstoneIdsBefore: async (before, limit) =>
      idList(await lock.run(() => db.prepare("SELECT id FROM brain_memories WHERE state = 'deleted' AND deleted_at < ? ORDER BY seq LIMIT ?").all(before, limit) as unknown as { id: string }[])),
    personalIdsOf: async (ownerId, limit) =>
      idList(await lock.run(() => db.prepare("SELECT id FROM brain_memories WHERE kind = 'personal' AND owner_id = ? AND state <> 'deleted' AND pin_message IS NULL ORDER BY seq LIMIT ?").all(ownerId, limit) as unknown as { id: string }[])),
    orphanedPersonalIds: async (limit) =>
      idList(
        await lock.run(
          () =>
            db
              .prepare("SELECT m.id AS id FROM brain_memories m WHERE m.kind = 'personal' AND m.state <> 'deleted' AND m.pin_message IS NULL AND NOT EXISTS (SELECT 1 FROM people p WHERE p.id = m.owner_id) ORDER BY m.seq LIMIT ?")
              .all(limit) as unknown as { id: string }[],
        ),
      ),
    versionCheckIds: async (before, limit) =>
      idList(
        await lock.run(
          () =>
            db
              .prepare("SELECT m.id AS id FROM brain_memories m WHERE m.state <> 'deleted' AND m.versions_checked_at < ? AND (SELECT COUNT(*) FROM brain_versions v WHERE v.memory_id = m.id) > 1 ORDER BY m.versions_checked_at, m.id LIMIT ?")
              .all(before, limit) as unknown as { id: string }[],
        ),
      ),
    memoryRowsByIds: (ids) => lock.run(() => db.prepare(`SELECT ${MEMORY} FROM brain_memories WHERE id IN (${marks(ids.length)}) ORDER BY seq`).all(...ids) as unknown as DbMemory[]),
    indexMemoryRows: (after, limit, hideAt) =>
      lock.run(() => db.prepare(`SELECT ${MEMORY}, seq FROM brain_memories m WHERE m.state IN ('active', 'flagged') AND ${notHidden('m')} AND m.seq > ? ORDER BY m.seq LIMIT ?`).all(hideAt, after, limit) as unknown as (DbMemory & { seq: number })[]),
    indexRevRows: (after, limit, hideAt) =>
      lock.run(() => db.prepare(`SELECT m.id AS id, m.rev AS rev, m.seq AS seq FROM brain_memories m WHERE m.state IN ('active', 'flagged') AND ${notHidden('m')} AND m.seq > ? ORDER BY m.seq LIMIT ?`).all(hideAt, after, limit) as unknown as { id: string; rev: number; seq: number }[]),
    supersedesRows: (after, limit, hideAt) =>
      lock.run(
        () =>
          db
            .prepare(
              `SELECT e.from_id AS from_id, e.to_id AS to_id, e.seq AS seq FROM brain_edges e
               JOIN brain_memories a ON a.id = e.from_id JOIN brain_memories b ON b.id = e.to_id
               WHERE e.kind = 'supersedes' AND a.state IN ('active', 'flagged') AND b.state IN ('active', 'flagged') AND ${notHidden('a')} AND ${notHidden('b')} AND e.seq > ? ORDER BY e.seq LIMIT ?`,
            )
            .all(hideAt, hideAt, after, limit) as unknown as { from_id: string; to_id: string; seq: number }[],
      ),
    edgeById: (id) => get<DbEdge>('SELECT id, kind, from_id, to_id, created_at, created_by FROM brain_edges WHERE id = ?', id),
    versionsByIds: (ids) => lock.run(() => db.prepare(`SELECT ${VERSION} FROM brain_versions WHERE id IN (${marks(ids.length)}) ORDER BY seq`).all(...ids) as unknown as DbVersion[]),
    tagsOfVersions: (ids) =>
      lock.run(() => db.prepare(`SELECT version_id, tag FROM brain_version_tags WHERE version_id IN (${marks(ids.length)}) ORDER BY version_id, tag`).all(...ids) as unknown as { version_id: string; tag: string }[]),
    resourcesOfVersions: (ids) =>
      lock.run(() => db.prepare(`SELECT version_id, id, pos, name, description, content FROM brain_resources WHERE version_id IN (${marks(ids.length)}) ORDER BY version_id, pos`).all(...ids) as unknown as DbResource[]),
    referencesOfVersions: (ids) =>
      lock.run(() => db.prepare(`SELECT version_id, pos, kind, value FROM brain_version_refs WHERE version_id IN (${marks(ids.length)}) ORDER BY version_id, pos`).all(...ids) as unknown as DbReference[]),
    tagCountRows: (scope) => {
      const s = scopeWhere(scope);
      return lock.run(
        () =>
          db
            .prepare(
              `SELECT t.tag AS tag, COUNT(*) AS n FROM brain_memories m JOIN brain_version_tags t ON t.version_id = m.version_id WHERE m.state IN ('active', 'flagged') AND ${s.sql} GROUP BY t.tag ORDER BY t.tag`,
            )
            .all(...s.args) as unknown as { tag: string; n: number }[],
      );
    },
    tagUseRows: (scope) => {
      const s = scopeWhere(scope);
      const mine = mineWhere(scope);
      return lock.run(() => db.prepare(`SELECT t.tag AS tag, m.project_id AS project_id, m.kind AS kind, CASE WHEN ${mine.sql} THEN 1 ELSE 0 END AS mine, COUNT(*) AS n FROM brain_memories m JOIN brain_version_tags t ON t.version_id = m.version_id WHERE m.state IN ('active', 'flagged') AND ${s.sql} GROUP BY t.tag, m.project_id, m.kind, mine ORDER BY t.tag, m.kind, COALESCE(m.project_id, 0), mine`).all(...mine.args, ...s.args) as unknown as { tag: string; project_id: number | null; kind: string; mine: number; n: number }[]);
    },
    ownTaggedRows: (scope, tag) => {
      const s = scopeWhere(scope);
      const mine = mineWhere(scope);
      return lock.run(() => db.prepare(`SELECT m.id AS id, m.kind AS kind, m.project_id AS project_id, m.version_id AS version_id FROM brain_memories m JOIN brain_version_tags t ON t.version_id = m.version_id WHERE m.state IN ('active', 'flagged') AND ${s.sql} AND t.tag = ? AND ${mine.sql} ORDER BY m.id`).all(...s.args, tag, ...mine.args) as unknown as { id: string; kind: string; project_id: number | null; version_id: string }[]);
    },
    insertLogRow: async (e) =>
      void (await run(`INSERT INTO brain_log (${LOG_COLUMNS}) VALUES (${marks(14)})`, e.t, e.act, e.memory_id, e.owner_id, e.project_id, e.person_id, e.agent_id, e.agent_name, e.session_id, e.loaded, e.query_text, e.memory_name, e.request_id, e.detail_json)),
    logRows: (f, limit, offset) =>
      lock.run(() => db.prepare(`SELECT seq, ${LOG_COLUMNS} FROM brain_log WHERE ${f.by} = ? ORDER BY t DESC, seq DESC LIMIT ? OFFSET ?`).all(f.value, limit, offset) as unknown as DbLog[]),
    countLogRows: async (f) => Number((await get<{ n: number }>(`SELECT COUNT(*) AS n FROM brain_log WHERE ${f.by} = ?`, f.value))?.n ?? 0),
    deleteLogOf: (memoryId) => run('DELETE FROM brain_log WHERE memory_id = ?', memoryId),
    logRowsOfRequest: (requestId) => lock.run(() => db.prepare(`SELECT seq, ${LOG_COLUMNS} FROM brain_log WHERE request_id = ? ORDER BY t, seq`).all(requestId) as unknown as DbLog[]),
    countLogOfRequest: async (requestId, act) => Number((await get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_log WHERE request_id = ? AND act = ?', requestId, act))?.n ?? 0),
    logRequestIdsOf: async (memoryId) => idList(await lock.run(() => db.prepare('SELECT request_id AS id FROM brain_log WHERE memory_id = ? AND request_id IS NOT NULL UNION SELECT id FROM brain_requests WHERE memory_id = ? OR source_memory = ? ORDER BY id').all(memoryId, memoryId, memoryId) as unknown as { id: string }[])),
    blankLogOf: async (memoryId) => void (await run('UPDATE brain_log SET memory_name = NULL, detail_json = NULL WHERE memory_id = ?', memoryId)),
    blankLogOfRequests: async (list) => void (await run(`UPDATE brain_log SET memory_name = NULL, detail_json = NULL WHERE request_id IN (${marks(list.length)})`, ...list)),
    blankUnnamedLog: async (before) => void (await run('UPDATE brain_log SET memory_name = NULL, detail_json = NULL WHERE memory_id IS NULL AND (memory_name IS NOT NULL OR detail_json IS NOT NULL) AND t < ?', before)),
    logSeqsBefore: (act, before, limit) =>
      lock.run(() => db.prepare('SELECT seq, t FROM brain_log WHERE act = ? AND t < ? ORDER BY t, seq LIMIT ?').all(act, before, limit) as unknown as { seq: number; t: number }[]),
    deleteLogRows: async (seqs) => void (await run(`DELETE FROM brain_log WHERE seq IN (${marks(seqs.length)})`, ...seqs)),
    insertShownRow: async (r) => void (await run('INSERT INTO brain_shown (session_id, memory_id, project_id, t) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, project_id, memory_id) DO NOTHING', r.session_id, r.memory_id, r.project_id, r.t)),
    shownCountRows: (sessionId) => lock.run(() => db.prepare('SELECT project_id, COUNT(*) AS n FROM brain_shown WHERE session_id = ? GROUP BY project_id ORDER BY project_id').all(sessionId) as unknown as { project_id: number; n: number }[]),
    shownSessionsBefore: async (before, after, limit) =>
      idList(await lock.run(() => db.prepare('SELECT session_id AS id FROM brain_shown WHERE session_id > ? GROUP BY session_id HAVING MAX(t) < ? ORDER BY session_id LIMIT ?').all(after, before, limit) as unknown as { id: string }[])),
    deleteShownOf: (sessionId) => run('DELETE FROM brain_shown WHERE session_id = ?', sessionId),
    weightSettingsRow: async () => (await get<{ value: string }>('SELECT value FROM settings WHERE key = ?', WEIGHT_SETTINGS_KEY))?.value,
    saveWeightSettingsRow: async (json) => void (await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', WEIGHT_SETTINGS_KEY, json)),
    brainLimitsRow: async () => (await get<{ value: string }>('SELECT value FROM settings WHERE key = ?', LIMITS_SETTINGS_KEY))?.value,
    saveBrainLimitsRow: async (json) => void (await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', LIMITS_SETTINGS_KEY, json)),
    // order-insensitive: the store reads the rows into a map by person id and answers in person-id order itself.
    personMemoryCountRows: (ownerIds) => lock.run(() => db.prepare(`SELECT owner_id, SUM(CASE WHEN state IN ('active', 'flagged') THEN 1 ELSE 0 END) AS live, SUM(CASE WHEN state = 'trashed' THEN 1 ELSE 0 END) AS trashed FROM brain_memories
      WHERE kind = 'personal' AND owner_id IN (${marks(ownerIds.length)}) GROUP BY owner_id`).all(...ownerIds) as unknown as { owner_id: number; live: number; trashed: number }[]),
    versionAuthorRows: (ids) => lock.run(() => db.prepare(`SELECT id, author_kind, author_id, author_name FROM brain_versions WHERE id IN (${marks(ids.length)}) ORDER BY id`).all(...ids) as unknown as DbVersionAuthor[]),
    // order-insensitive: the weights are read into a map by id.
    weightRows: (ids) => lock.run(() => db.prepare(`SELECT id, state, weight_use, weight_vote, weight_at FROM brain_memories WHERE id IN (${marks(ids.length)})`).all(...ids) as unknown as DbWeight[]),
    setWeightRow: async (id, use, vote, at) => void (await run('UPDATE brain_memories SET weight_use = ?, weight_vote = ?, weight_at = ? WHERE id = ?', use, vote, at, id)),
    staleWeightIds: async (before, limit) =>
      idList(await lock.run(() => db.prepare("SELECT id FROM brain_memories WHERE weight_at < ? AND state <> 'deleted' AND (weight_use <> 0 OR weight_vote <> 0) ORDER BY weight_at, id LIMIT ?").all(before, limit) as unknown as { id: string }[])),
    voteRow: (memoryId, personId) => get<DbVote>(`SELECT ${VOTE} FROM brain_votes WHERE memory_id = ? AND person_id = ?`, memoryId, personId),
    upsertVoteRow: async (v) =>
      void (await run(
        `INSERT INTO brain_votes (${VOTE}) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(memory_id, person_id) DO UPDATE SET vote_id = excluded.vote_id, agent_id = excluded.agent_id, reason = excluded.reason, amount = excluded.amount, t = excluded.t`,
        v.memory_id, v.person_id, v.vote_id, v.agent_id, v.reason, v.amount, v.t,
      )),
    deleteVoteRow: async (memoryId, personId) => void (await run('DELETE FROM brain_votes WHERE memory_id = ? AND person_id = ?', memoryId, personId)),
    staleVoteRows: (before, limit) => lock.run(() => db.prepare(`SELECT ${VOTE} FROM brain_votes WHERE t < ? ORDER BY t, memory_id, person_id LIMIT ?`).all(before, limit) as unknown as DbVote[]),
    insertVoteEventRow: async (e) => void (await run('INSERT INTO brain_vote_events (vote_id, memory_id, event, reason, amount, t) VALUES (?, ?, ?, ?, ?, ?)', e.vote_id, e.memory_id, e.event, e.reason, e.amount, e.t)),
    voteEventRows: (memoryId) => lock.run(() => db.prepare('SELECT vote_id, memory_id, event, reason, amount, t FROM brain_vote_events WHERE memory_id = ? ORDER BY seq').all(memoryId) as unknown as DbVoteEvent[]),
    useDayRows: (memoryId) => lock.run(() => db.prepare('SELECT memory_id, day, kind, n FROM brain_use_days WHERE memory_id = ? ORDER BY day, kind').all(memoryId) as unknown as DbUseDay[]),
    visitRow: (personId) => get<DbVisit>('SELECT person_id, seen_at, since_at FROM brain_visits WHERE person_id = ?', personId),
    saveVisitRow: async (v) => void (await run('INSERT INTO brain_visits (person_id, seen_at, since_at) VALUES (?, ?, ?) ON CONFLICT(person_id) DO UPDATE SET seen_at = excluded.seen_at, since_at = excluded.since_at', v.person_id, v.seen_at, v.since_at)),
    useDaysOfOwner: (ownerId, fromDay, toDay) => lock.run(() => db.prepare(`SELECT d.day AS day, d.kind AS kind, SUM(d.n) AS n FROM brain_use_days d JOIN brain_memories m ON m.id = d.memory_id
      WHERE m.kind = 'personal' AND m.owner_id = ? AND d.day >= ? AND d.day <= ? GROUP BY d.day, d.kind ORDER BY d.day, d.kind`).all(ownerId, fromDay, toDay) as unknown as { day: number; kind: string; n: number }[]),
    voteCountsOnOwner: (ownerId, since) => lock.run(() => db.prepare(`SELECT v.reason AS reason, COUNT(*) AS n FROM brain_votes v JOIN brain_memories m ON m.id = v.memory_id
      WHERE m.kind = 'personal' AND m.owner_id = ? AND v.t >= ? GROUP BY v.reason ORDER BY v.reason`).all(ownerId, since) as unknown as { reason: string; n: number }[]),
    addUseDay: async (memoryId, day, kind) => void (await run('INSERT INTO brain_use_days (memory_id, day, kind, n) VALUES (?, ?, ?, 1) ON CONFLICT(memory_id, day, kind) DO UPDATE SET n = n + 1', memoryId, day, kind)),
    useMarkExists: async (m) => (await get('SELECT 1 AS x FROM brain_use_marks WHERE memory_id = ? AND person_id = ? AND day = ? AND kind = ?', m.memory_id, m.person_id, m.day, m.kind)) !== undefined,
    insertUseMark: async (m) => void (await run('INSERT INTO brain_use_marks (memory_id, person_id, day, kind) VALUES (?, ?, ?, ?)', m.memory_id, m.person_id, m.day, m.kind)),
    useMarkSeqsBefore: async (day, limit) => (await lock.run(() => db.prepare('SELECT seq FROM brain_use_marks WHERE day < ? ORDER BY day, seq LIMIT ?').all(day, limit) as unknown as { seq: number }[])).map((r) => Number(r.seq)),
    deleteUseMarkRows: async (seqs) => void (await run(`DELETE FROM brain_use_marks WHERE seq IN (${marks(seqs.length)})`, ...seqs)),
    insertFlagRow: async (memoryId, personId, t, reason) => (await run('INSERT INTO brain_flags (memory_id, person_id, t, reason) VALUES (?, ?, ?, ?) ON CONFLICT (memory_id, person_id) DO NOTHING', memoryId, personId, t, reason)) > 0,
    deleteFlagRows: (memoryId) => run('DELETE FROM brain_flags WHERE memory_id = ?', memoryId),
    deleteFlagRow: (memoryId, personId) => run('DELETE FROM brain_flags WHERE memory_id = ? AND person_id = ?', memoryId, personId),
    flagCount: async (memoryId) => Number((await get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_flags WHERE memory_id = ?', memoryId))?.n ?? 0),
    flaggerRows: (memoryId) =>
      lock.run(() => db.prepare('SELECT f.person_id AS person_id, p.name AS person_name, f.t AS t, f.reason AS reason FROM brain_flags f JOIN people p ON p.id = f.person_id WHERE f.memory_id = ? ORDER BY f.t, f.person_id').all(memoryId) as unknown as { person_id: number; person_name: string; t: number; reason: string | null }[]),
    flaggerRowsOf: (ids) => lock.run(() => db.prepare(`SELECT f.memory_id AS memory_id, f.person_id AS person_id, p.name AS person_name, f.t AS t, f.reason AS reason FROM brain_flags f JOIN people p ON p.id = f.person_id WHERE f.memory_id IN (${marks(ids.length)}) ORDER BY f.t, f.person_id, f.memory_id`).all(...ids) as unknown as { memory_id: string; person_id: number; person_name: string; t: number; reason: string | null }[]),
    replaceFlagReason: async (memoryId, personId, reason) => (await run("UPDATE brain_flags SET reason = ? WHERE memory_id = ? AND person_id = ? AND (reason IS NULL OR reason = 'unsafe') AND (reason IS NULL OR reason <> ?)", reason, memoryId, personId, reason)) > 0,
    // order-insensitive: the counts are read into a map by memory id.
    flagCounts: (ids) => lock.run(() => db.prepare(`SELECT memory_id, COUNT(*) AS n FROM brain_flags WHERE memory_id IN (${marks(ids.length)}) GROUP BY memory_id`).all(...ids) as unknown as { memory_id: string; n: number }[]),
    flaggedIds: async (min, after, limit) =>
      (await lock.run(() => db.prepare('SELECT memory_id AS id FROM brain_flags WHERE memory_id > ? GROUP BY memory_id HAVING COUNT(*) >= ? ORDER BY memory_id LIMIT ?').all(after, min, limit) as unknown as { id: string }[])).map((r) => r.id),
    insertNoticeRow: async (n) =>
      void (await run('INSERT INTO brain_project_notices (id, kind, project_id, person_id, memory_id, severity, head, rest, terminal, link_json, notice_key, created_at, acknowledged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', n.id, n.kind, n.project_id, n.person_id, n.memory_id, n.severity, n.head, n.rest, n.terminal, n.link_json, n.notice_key, n.created_at, n.acknowledged_at)),
    noticeExists: async (key, personId) => (await get('SELECT 1 AS x FROM brain_project_notices WHERE notice_key = ? AND person_id = ?', key, personId)) !== undefined,
    noticeRows: (personId, since, limit) =>
      lock.run(() => db.prepare('SELECT id, kind, project_id, person_id, memory_id, severity, head, rest, terminal, link_json, notice_key, created_at, acknowledged_at FROM brain_project_notices WHERE person_id = ? AND acknowledged_at IS NULL AND created_at > ? ORDER BY created_at DESC, id DESC LIMIT ?').all(personId, since, limit) as unknown as DbProjectNotice[]),
    acknowledgeNoticeRow: async (id, personId, now) => (await run('UPDATE brain_project_notices SET acknowledged_at = ? WHERE id = ? AND person_id = ? AND acknowledged_at IS NULL', now, id, personId)) > 0,
    deleteUnacknowledgedNotices: (key) => run('DELETE FROM brain_project_notices WHERE notice_key = ? AND acknowledged_at IS NULL', key),
    deleteNoticesBefore: (at) => run('DELETE FROM brain_project_notices WHERE created_at <= ?', at),
    deleteNoticesOf: (memoryId) => run('DELETE FROM brain_project_notices WHERE memory_id = ?', memoryId),
    // order-insensitive: the ids are read into a set.
    knownPeople: async (ids) => (await lock.run(() => db.prepare(`SELECT id FROM people WHERE id IN (${marks(ids.length)})`).all(...ids) as unknown as { id: number }[])).map((r) => Number(r.id)),
    projectKnown: async (id) => (await get('SELECT 1 AS x FROM projects WHERE id = ?', id)) !== undefined,
    purgeWeightOf: async (memoryId) => {
      for (const t of ['brain_votes', 'brain_vote_events', 'brain_use_days', 'brain_use_marks']) await run(`DELETE FROM ${t} WHERE memory_id = ?`, memoryId);
      await run('UPDATE brain_memories SET weight_use = 0, weight_vote = 0, weight_at = 0 WHERE id = ?', memoryId);
    },
  };
}
