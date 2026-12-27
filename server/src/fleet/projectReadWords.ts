// What an Admin who is not a member of a project reads of it, and how that is told (#1433, SPEC 13.13, DECISIONS 82): the thread each read is recorded under, and its words. An Admin who is not a member reads a project's
// memories, its log, or a session that was shown them, and the project's maintainers (with none, its members and the other Admins) are told in the console and in `podium-reporter`. Words only: a project, an Admin, a session's
// name and its owner, and a count. Never a memory's text. The one words in it that a person typed are an Admin's search of a project's memories (#1587, DECISIONS 82): the project's maintainers are told what was searched for.
import { adminWho } from './credentialReplacements.js';
import type { SessionReadKind } from './sessionReads.js';

/** What of a session an Admin read: one of its kinds of read, its recording, or the messages it was part of (a conversation with another orchestrator or in Chat), which show the same way (#1406). */
export type ProjectSessionRead = SessionReadKind | 'replay' | 'messages';

/** How a notice names an Admin who reads a project they are not a member of: "Dana (an Admin, not a member)", and the admin secret, which every other notice calls "Admin", as "Admin (not a member)". */
export function readerWho(name: string): string {
  const who = adminWho(name);
  return who.endsWith(' (an Admin)') ? `${who.slice(0, -1)}, not a member)` : `${who} (not a member)`;
}

/** The threads of these reads start with this, then the project's id. */
export const PROJECT_READ_PREFIX = 'pm:';

/** What was read: the project's memory log, its memories (a list or one), the log of one of its memories, or a person's session that was shown its memories (by the kind of read, a replay included). */
export type ProjectWhat = { kind: 'log' } | { kind: 'memories' } | { kind: 'memory-log' } | { kind: 'requests' } | { kind: 'search'; query: string } | { kind: 'flag-reason' } | { kind: 'memory-name' } | { kind: 'session'; read: ProjectSessionRead; sessionId: string };

/** The most characters of a search's words a thread holds once they are percent-encoded: the thread is a key in every database, and the words are the part of it that varies. */
const SEARCH_THREAD_MAX = 200;

/** The words of a search as a notice and its thread hold them: the front of the words that fits, cut by whole characters. The memory log keeps the words as they were typed (up to its own limit). */
export function fitSearch(query: string): string {
  let out = [...query];
  while (out.length > 0 && encodeURIComponent(out.join('')).length > SEARCH_THREAD_MAX) out = out.slice(0, -1);
  return out.join('');
}

/** The Admin log's kind for an Admin's search of a project's memories (#1587). Its line holds the words searched for. */
export const SEARCH_LOG_KIND = 'project_memory_search';

/** The line of the Admin log as an Admin other than the one who searched reads it: the words are the searching Admin's and the project's maintainers', so they are cut out (#1587, DECISIONS 82). */
export const redactSearchLog = (detail: string): string => detail.replace(/ for “.*”(?=, (?:not being a member|as a maintainer))/s, '');

export const projectThread = (projectId: number, w: ProjectWhat): string =>
  `${PROJECT_READ_PREFIX}${projectId}:${w.kind === 'session' ? `s:${w.read}:${w.sessionId}` : w.kind === 'search' ? `q:${encodeURIComponent(fitSearch(w.query))}` : w.kind === 'memories' ? 'mem' : w.kind === 'flag-reason' ? 'why' : w.kind === 'memory-log' ? 'mlog' : w.kind === 'requests' ? 'req' : w.kind === 'memory-name' ? 'mn' : 'log'}`;

const SESSION_READS: readonly string[] = ['ask', 'activity', 'text', 'live', 'replay', 'messages'];

/** The project and what was read from a thread of these reads; null for any other thread. */
export function parseProjectThread(thread: string): { projectId: number; what: ProjectWhat } | null {
  if (!thread.startsWith(PROJECT_READ_PREFIX)) return null;
  const m = /^(\d{1,12}):(log|mem|why|mlog|mn|req|q:([^:]{1,200})|s:([a-z]+):(.{1,200}))$/.exec(thread.slice(PROJECT_READ_PREFIX.length));
  if (!m) return null;
  const projectId = Number(m[1]);
  if (m[2] === 'log') return { projectId, what: { kind: 'log' } };
  if (m[2] === 'req') return { projectId, what: { kind: 'requests' } };
  if (m[2] === 'mem') return { projectId, what: { kind: 'memories' } };
  if (m[2] === 'why') return { projectId, what: { kind: 'flag-reason' } };
  if (m[2] === 'mlog') return { projectId, what: { kind: 'memory-log' } };
  if (m[2] === 'mn') return { projectId, what: { kind: 'memory-name' } };
  if (m[3] !== undefined) {
    try {
      return { projectId, what: { kind: 'search', query: decodeURIComponent(m[3]) } };
    } catch {
      return null;
    }
  }
  return SESSION_READS.includes(m[4]!) ? { projectId, what: { kind: 'session', read: m[4] as ProjectSessionRead, sessionId: m[5]! } } : null;
}

/** The names a sentence needs: the project, and for a session its name, owner and how many memories of the project it was shown (undefined when that is not known). */
export interface ProjectWords {
  project: string;
  session?: string;
  owner?: string;
  shown?: number;
}

const VERBS: Record<ProjectSessionRead, [string, string]> = {
  ask: ['is reading', 'read'], activity: ['is reading', 'read'], text: ['is reading', 'read'], live: ['is watching', 'watched'], replay: ['is replaying', 'replayed'], messages: ['is reading', 'read'],
};
const OF: Record<ProjectSessionRead, string> = {
  ask: 'a waiting question, plan or tool request of', activity: 'the stored Activity of', text: 'the whole prompt and answer of an agent in', live: 'the live activity of an agent in', replay: 'a recording of', messages: 'the messages of an agent in',
};

/** What the Admin does, after "Dana (an Admin, not a member) ": "is reading podium’s memory log" while it is live, "read podium’s memory log" after it. */
export function projectPhrase(w: ProjectWhat, n: ProjectWords, live: boolean): string {
  const p = `${n.project}’s`;
  if (w.kind === 'log') return `${live ? 'is reading' : 'read'} ${p} memory log`;
  if (w.kind === 'memories') return `${live ? 'is reading' : 'read'} ${p} memories`;
  // A flagged memory opened with the reason its flaggers gave (#1586): the same read of the memories, and the words say the reason is part of it.
  if (w.kind === 'flag-reason') return `${live ? 'is reading' : 'read'} ${p} memories, including why it was flagged`;
  if (w.kind === 'requests') return `${live ? 'is reading' : 'read'} ${p} requests`;
  // With no words (`query` empty), as the record every Admin reads has it: who searched and what, and not what for.
  if (w.kind === 'search') return `${live ? 'is searching' : 'searched'} ${p} memories${w.query === '' ? '' : ` for “${w.query}”`}`;
  if (w.kind === 'memory-log') return `${live ? 'is reading' : 'read'} the log of one of ${p} memories`;
  // A name shown to the Admin because a memory they opened links to it (#1850): the words say a name was seen and no more, live and after.
  if (w.kind === 'memory-name') return `saw the name of a memory of ${n.project}`;
  const shown = n.shown === undefined ? `memories of ${n.project}` : `${n.shown} ${n.shown === 1 ? 'memory' : 'memories'} of ${n.project}`;
  return `${VERBS[w.read][live ? 0 : 1]} ${OF[w.read]} ${n.owner ?? 'someone'}’s session ${n.session ?? ''}, which was shown ${shown}`.replace(/ ,/, ',');
}
