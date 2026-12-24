// The queries of the reviewer's store (#1407) on MariaDB: the same statements as SQLite's `brainReview.ts`, over `MariaDbConn`. The logic is `brainReviewStoreOver` in `../brainReviewStore.ts`.
import type { BrainReviewDb, DbProposal, DbProposalFilter, DbRun } from '../brainReviewStore.js';
import type { MariaDbConn } from './conn.js';

type Arg = string | number | null;

const RUN = 'id, starter_id, starter_name, session_id, project_id, started_at, ended_at, ended_how, agent_id, agent_name';
const PROPOSAL = 'id, run_id, starter_id, starter_name, project_id, memory_id, memory_kind, memory_name, base_version, change_kind, reason, note, content_json, target_memory, state, created_at, decided_at, decided_by, decision_reason, request_id, agent_id, agent_name';
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

/** The WHERE of a list of proposals, on `brain_review_proposals`, and the values it binds. */
function proposalWhere(f: DbProposalFilter): { sql: string; args: Arg[] } {
  const terms: string[] = ['1 = 1'];
  const args: Arg[] = [];
  if (f.starter_id !== undefined) (terms.push('starter_id = ?'), args.push(f.starter_id));
  if (f.project_id !== undefined) (terms.push('project_id = ?'), args.push(f.project_id));
  if (f.project_ids !== undefined) (terms.push(`project_id IN (${marks(f.project_ids.length)})`), args.push(...f.project_ids));
  if (f.run_id !== undefined) (terms.push('run_id = ?'), args.push(f.run_id));
  if (f.memory_id !== undefined) (terms.push('memory_id = ?'), args.push(f.memory_id));
  if (f.memory_kind !== undefined) (terms.push('memory_kind = ?'), args.push(f.memory_kind));
  if (f.states.length > 0) (terms.push(`state IN (${marks(f.states.length)})`), args.push(...f.states));
  return { sql: terms.join(' AND '), args };
}

export function mariaBrainReviewDb(db: MariaDbConn): BrainReviewDb {
  const run = (sql: string, params: Arg[]): Promise<number> => db.run(sql, params);
  return {
    tx: (fn) => db.tx(fn),
    reviewerRow: (personId) => db.get<{ enabled: number }>('SELECT enabled FROM brain_reviewers WHERE person_id = ?', [personId]),
    upsertReviewer: async (personId, enabled, now) =>
      void (await run('INSERT INTO brain_reviewers (person_id, enabled, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), updated_at = VALUES(updated_at)', [personId, enabled, now])),
    insertRun: async (r) =>
      void (await run(`INSERT INTO brain_review_runs (${RUN}) VALUES (${marks(10)})`, [r.id, r.starter_id, r.starter_name, r.session_id, r.project_id, r.started_at, r.ended_at, r.ended_how, r.agent_id, r.agent_name])),
    runRow: (id) => db.get<DbRun>(`SELECT ${RUN} FROM brain_review_runs WHERE id = ?`, [id]),
    openRunsOfSession: (sessionId) => db.all<DbRun>(`SELECT ${RUN} FROM brain_review_runs WHERE session_id = ? AND ended_at IS NULL ORDER BY started_at DESC, id`, [sessionId]),
    runRowsOf: (personId, limit) =>
      db.all<DbRun>(`SELECT ${RUN} FROM brain_review_runs WHERE starter_id = ? ORDER BY started_at DESC, id LIMIT ?`, [personId, limit]),
    endRunRow: (id, how, at) => run('UPDATE brain_review_runs SET ended_at = ?, ended_how = ? WHERE id = ? AND ended_at IS NULL', [at, how, id]),
    setRunAgent: async (id, agent) => void (await run('UPDATE brain_review_runs SET agent_id = ?, agent_name = ? WHERE id = ? AND agent_id IS NULL', [agent.id, agent.name, id])),
    openRunsIn: (personId, projectId) => db.all<DbRun>(`SELECT ${RUN} FROM brain_review_runs WHERE starter_id = ? AND project_id = ? AND ended_at IS NULL ORDER BY started_at DESC, id`, [personId, projectId]),
    countReads: async (runId) => Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_review_reads WHERE run_id = ?', [runId]))?.n ?? 0),
    readIds: async (runId) => (await db.all<{ memory_id: string }>('SELECT memory_id FROM brain_review_reads WHERE run_id = ? ORDER BY t, memory_id', [runId])).map((r) => r.memory_id),
    // Whether it was new is read first: the caller holds a transaction, and the gate of every transaction keeps two writers from interleaving (no INSERT IGNORE, see upserts.test.ts).
    insertRead: async (runId, memoryId, t) => {
      if ((await db.get('SELECT 1 AS x FROM brain_review_reads WHERE run_id = ? AND memory_id = ?', [runId, memoryId])) !== undefined) return false;
      await run('INSERT INTO brain_review_reads (run_id, memory_id, t) VALUES (?, ?, ?)', [runId, memoryId, t]);
      return true;
    },
    lastReadRows: (ids) => db.all<{ memory_id: string; t: number }>(`SELECT memory_id, MAX(t) AS t FROM brain_review_reads WHERE memory_id IN (${marks(ids.length)}) GROUP BY memory_id ORDER BY memory_id`, ids),
    countProposalsOf: async (runId) => Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_review_proposals WHERE run_id = ?', [runId]))?.n ?? 0),
    insertProposal: async (p) =>
      void (await run(`INSERT INTO brain_review_proposals (${PROPOSAL}) VALUES (${marks(22)})`, [
        p.id, p.run_id, p.starter_id, p.starter_name, p.project_id, p.memory_id, p.memory_kind, p.memory_name, p.base_version, p.change_kind, p.reason, p.note, p.content_json, p.target_memory, p.state, p.created_at, p.decided_at, p.decided_by, p.decision_reason,
        p.request_id, p.agent_id, p.agent_name,
      ])),
    proposalRow: (id) => db.get<DbProposal>(`SELECT ${PROPOSAL} FROM brain_review_proposals WHERE id = ?`, [id]),
    proposalRows: (f, limit, offset) => {
      const w = proposalWhere(f);
      return db.all<DbProposal>(`SELECT ${PROPOSAL} FROM brain_review_proposals WHERE ${w.sql} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`, [...w.args, limit, offset]);
    },
    countProposalRows: async (f) => {
      const w = proposalWhere(f);
      return Number((await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM brain_review_proposals WHERE ${w.sql}`, w.args))?.n ?? 0);
    },
    decideProposalRow: (id, d) =>
      run(
        "UPDATE brain_review_proposals SET state = ?, decided_at = ?, decided_by = ?, decision_reason = ?, request_id = ?, content_json = NULL WHERE id = ? AND (state = 'open' OR (state = 'stale' AND ? IN ('rejected', 'dismissed', 'again')) OR (state = 'again' AND ? = 'dismissed'))",
        [d.state, d.at, d.by, d.reason, d.request_id, id, d.state, d.state],
      ),
    expireProposalsBefore: (before, now) =>
      run("UPDATE brain_review_proposals SET state = 'expired', decided_at = ?, content_json = NULL, reason = NULL, note = NULL, memory_name = NULL WHERE state = 'open' AND created_at < ?", [now, before]),
    deleteProposalsBefore: (before) => run("DELETE FROM brain_review_proposals WHERE state <> 'open' AND COALESCE(decided_at, created_at) < ?", [before]),
    endRunsStartedBefore: (startedBefore, ms) => run("UPDATE brain_review_runs SET ended_at = started_at + ?, ended_how = 'time' WHERE ended_at IS NULL AND started_at <= ?", [ms, startedBefore]),
    deleteRunsBefore: (before) => run('DELETE FROM brain_review_runs WHERE ended_at < ? AND NOT EXISTS (SELECT 1 FROM brain_review_proposals p WHERE p.run_id = brain_review_runs.id)', [before]),
  };
}
