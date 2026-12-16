// The record of what a session was shown, made from the memory log for a database that was upgraded (#1406), once for every adapter. Before the record there was only the log: a session's opens, and the ids of
// what its loads and searches named. Without this a session that existed before the upgrade would be read by an Admin with no one told, because the record would be empty for it. An adapter's migration pages
// through the log with its own SQL and hands each page to the two functions here, so the rules are the same on every adapter and nothing here names a database (one adapter's step is synchronous, so these are too).
//
// What is made is the best the log can say: an open is under the project the log row names (the project it belonged to when it was opened), and an id in a load or a search is under the project the memory
// belongs to NOW, because the log did not keep it for each id. A person's own memory, an id that names no memory any more and a row of no session are left out. The adapter writes with a
// conflict-ignoring insert, so a step that stopped half way runs again and adds nothing twice.

/** A row of the memory log, as far as this reads it. */
export interface ShownLogRow {
  seq: number;
  t: number;
  act: string;
  memory_id: string | null;
  project_id: number | null;
  session_id: string;
  loaded: string | null;
}

export interface ShownRow {
  session_id: string;
  memory_id: string;
  project_id: number;
  t: number;
}

/** How many log rows one page of the migration reads, and how many ids one query of their projects asks. */
export const SHOWN_BACKFILL_PAGE = 500;
export const SHOWN_BACKFILL_IDS = 200;

/** What a page of the log says: the opens, which name their project, and the ids of loads and searches, whose project is the memory's. */
export function readShownLog(rows: ShownLogRow[]): { opens: ShownRow[]; named: { session: string; id: string; t: number }[] } {
  const opens: ShownRow[] = [];
  const named: { session: string; id: string; t: number }[] = [];
  for (const r of rows) {
    if (r.act === 'open') {
      if (r.memory_id !== null && r.project_id !== null) opens.push({ session_id: r.session_id, memory_id: r.memory_id, project_id: Number(r.project_id), t: Number(r.t) });
      continue;
    }
    if (r.loaded === null) continue;
    let ids: unknown = [];
    try {
      ids = JSON.parse(r.loaded);
    } catch {
      ids = [];
    }
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string' && id !== '') named.push({ session: r.session_id, id, t: Number(r.t) });
  }
  return { opens, named };
}

/** The named ids that are project memories, with the project they belong to now; `projects` holds what the adapter found for the ids. */
export function shownOfNamed(named: { session: string; id: string; t: number }[], projects: Map<string, number>): ShownRow[] {
  return named.flatMap((n) => {
    const projectId = projects.get(n.id);
    return projectId === undefined ? [] : [{ session_id: n.session, memory_id: n.id, project_id: projectId, t: n.t }];
  });
}
