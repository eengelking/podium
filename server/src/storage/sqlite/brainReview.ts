// The queries of the reviewer's store (#1407) on SQLite. The logic is `brainReviewStoreOver` in `../brainReviewStore.ts`; this is one statement for each of its queries, each run under the connection's lock, and a
// transaction that holds the lock for its callback.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { BrainReviewDb, DbProposal, DbProposalFilter, DbRun } from '../brainReviewStore.js';

const RUN = 'id, starter_id, starter_name, session_id, project_id, started_at, ended_at, ended_how, agent_id, agent_name';
const PROPOSAL = 'id, run_id, starter_id, starter_name, project_id, memory_id, memory_kind, memory_name, base_version, change_kind, reason, note, content_json, target_memory, state, created_at, decided_at, decided_by, decision_reason, request_id, agent_id, agent_name';
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** The WHERE of a list of proposals, on `brain_review_proposals`, and the values it binds. */
function proposalWhere(f: DbProposalFilter): { sql: string; args: SQLInputValue[] } {
  const terms: string[] = ['1 = 1'];
  const args: SQLInputValue[] = [];
  if (f.starter_id !== undefined) (terms.push('starter_id = ?'), args.push(f.starter_id));
  if (f.project_id !== undefined) (terms.push('project_id = ?'), args.push(f.project_id));
  if (f.project_ids !== undefined) (terms.push(`project_id IN (${marks(f.project_ids.length)})`), args.push(...f.project_ids));
  if (f.run_id !== undefined) (terms.push('run_id = ?'), args.push(f.run_id));
  if (f.memory_id !== undefined) (terms.push('memory_id = ?'), args.push(f.memory_id));
  if (f.memory_kind !== undefined) (terms.push('memory_kind = ?'), args.push(f.memory_kind));
  if (f.states.length > 0) (terms.push(`state IN (${marks(f.states.length)})`), args.push(...f.states));
  return { sql: terms.join(' AND '), args };
}

export function sqliteBrainReviewDb(db: DatabaseSync, lock: AsyncLock): BrainReviewDb {
  const get = <T>(sql: string, ...args: SQLInputValue[]): Promise<T | undefined> => lock.run(() => db.prepare(sql).get(...args) as unknown as T | undefined);
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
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
    reviewerRow: (personId) => get<{ enabled: number }>('SELECT enabled FROM brain_reviewers WHERE person_id = ?', personId),
    upsertReviewer: async (personId, enabled, now) =>
      void (await run('INSERT INTO brain_reviewers (person_id, enabled, updated_at) VALUES (?, ?, ?) ON CONFLICT (person_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at', personId, enabled, now)),
    insertRun: async (r) =>
      void (await run(`INSERT INTO brain_review_runs (${RUN}) VALUES (${marks(10)})`, r.id, r.starter_id, r.starter_name, r.session_id, r.project_id, r.started_at, r.ended_at, r.ended_how, r.agent_id, r.agent_name)),
    runRow: (id) => get<DbRun>(`SELECT ${RUN} FROM brain_review_runs WHERE id = ?`, id),
    openRunsOfSession: (sessionId) => lock.run(() => db.prepare(`SELECT ${RUN} FROM brain_review_runs WHERE session_id = ? AND ended_at IS NULL ORDER BY started_at DESC, id`).all(sessionId) as unknown as DbRun[]),
    runRowsOf: (personId, limit) => lock.run(() => db.prepare(`SELECT ${RUN} FROM brain_review_runs WHERE starter_id = ? ORDER BY started_at DESC, id LIMIT ?`).all(personId, limit) as unknown as DbRun[]),
    endRunRow: (id, how, at) => run('UPDATE brain_review_runs SET ended_at = ?, ended_how = ? WHERE id = ? AND ended_at IS NULL', at, how, id),
    setRunAgent: async (id, agent) => void (await run('UPDATE brain_review_runs SET agent_id = ?, agent_name = ? WHERE id = ? AND agent_id IS NULL', agent.id, agent.name, id)),
    openRunsIn: (personId, projectId) => lock.run(() => db.prepare(`SELECT ${RUN} FROM brain_review_runs WHERE starter_id = ? AND project_id = ? AND ended_at IS NULL ORDER BY started_at DESC, id`).all(personId, projectId) as unknown as DbRun[]),
    countReads: async (runId) => Number((await get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_review_reads WHERE run_id = ?', runId))?.n ?? 0),
    readIds: async (runId) => (await lock.run(() => db.prepare('SELECT memory_id FROM brain_review_reads WHERE run_id = ? ORDER BY t, memory_id').all(runId) as unknown as { memory_id: string }[])).map((r) => r.memory_id),
    insertRead: async (runId, memoryId, t) => (await run('INSERT INTO brain_review_reads (run_id, memory_id, t) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', runId, memoryId, t)) > 0,
    lastReadRows: (ids) => lock.run(() => db.prepare(`SELECT memory_id, MAX(t) AS t FROM brain_review_reads WHERE memory_id IN (${marks(ids.length)}) GROUP BY memory_id ORDER BY memory_id`).all(...ids) as unknown as { memory_id: string; t: number }[]),
    countProposalsOf: async (runId) => Number((await get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_review_proposals WHERE run_id = ?', runId))?.n ?? 0),
    insertProposal: async (p) =>
      void (await run(
        `INSERT INTO brain_review_proposals (${PROPOSAL}) VALUES (${marks(22)})`,
        p.id, p.run_id, p.starter_id, p.starter_name, p.project_id, p.memory_id, p.memory_kind, p.memory_name, p.base_version, p.change_kind, p.reason, p.note, p.content_json, p.target_memory, p.state, p.created_at, p.decided_at, p.decided_by, p.decision_reason,
        p.request_id, p.agent_id, p.agent_name,
      )),
    proposalRow: (id) => get<DbProposal>(`SELECT ${PROPOSAL} FROM brain_review_proposals WHERE id = ?`, id),
    proposalRows: (f, limit, offset) => {
      const w = proposalWhere(f);
      return lock.run(() => db.prepare(`SELECT ${PROPOSAL} FROM brain_review_proposals WHERE ${w.sql} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`).all(...w.args, limit, offset) as unknown as DbProposal[]);
    },
    countProposalRows: async (f) => {
      const w = proposalWhere(f);
      return Number((await get<{ n: number }>(`SELECT COUNT(*) AS n FROM brain_review_proposals WHERE ${w.sql}`, ...w.args))?.n ?? 0);
    },
    decideProposalRow: (id, d) =>
      run(
        "UPDATE brain_review_proposals SET state = ?, decided_at = ?, decided_by = ?, decision_reason = ?, request_id = ?, content_json = NULL WHERE id = ? AND (state = 'open' OR (state = 'stale' AND ? IN ('rejected', 'dismissed', 'again')) OR (state = 'again' AND ? = 'dismissed'))",
        d.state, d.at, d.by, d.reason, d.request_id, id, d.state, d.state,
      ),
    expireProposalsBefore: (before, now) =>
      run("UPDATE brain_review_proposals SET state = 'expired', decided_at = ?, content_json = NULL, reason = NULL, note = NULL, memory_name = NULL WHERE state = 'open' AND created_at < ?", now, before),
    deleteProposalsBefore: (before) => run("DELETE FROM brain_review_proposals WHERE state <> 'open' AND COALESCE(decided_at, created_at) < ?", before),
    endRunsStartedBefore: (startedBefore, ms) => run("UPDATE brain_review_runs SET ended_at = started_at + ?, ended_how = 'time' WHERE ended_at IS NULL AND started_at <= ?", ms, startedBefore),
    deleteRunsBefore: (before) => run('DELETE FROM brain_review_runs WHERE ended_at < ? AND NOT EXISTS (SELECT 1 FROM brain_review_proposals p WHERE p.run_id = brain_review_runs.id)', before),
  };
}
