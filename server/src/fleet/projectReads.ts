// An Admin who is not a member of a project reads its memories, its log, or a session that was shown them (#1433, SPEC 13.13, DECISIONS 82): the read is recorded before anything is answered and the project's maintainers are
// told (with none, its members and the other Admins). An Admin who is a member is a maintainer: the read is logged and no one is told. Never any text. The time is injected.
import type { AdminReads, ReadSubject } from './chatAdminReads.js';
import { readSubject } from './chatAdminReads.js';
import type { ChatViewer } from './chatTypes.js';
import { MAX_PAGE_SIZE } from '../storage/rows.js';
import type { Storage } from '../storage/types.js';
import { parseProjectThread, projectPhrase, readerWho, projectThread, type ProjectWhat, type ProjectWords } from './projectReadWords.js';
import type { SessionReadKind } from './sessionReads.js';

/** How long one look at which projects a session was shown is reused, so a read's ping does not scan the memory log again. */
const SHOWN_CACHE_MS = 60_000;
/** The most sessions the cache holds. */
const MAX_SHOWN_CACHED = 500;
/** An Admin who is a member reads with no notice, and the Admin log says it at most this often for one Admin and one read. */
const LOGGED_EVERY_MS = 30 * 60_000;
/** The most reads the "logged lately" memory holds; a new one past it drops the oldest, whose line is then at worst written once more. */
const MAX_LOGGED = 1000;

export interface ProjectReadDeps {
  storage: Pick<Storage, 'people' | 'projects'>;
  /** Which projects' memories a session was shown, with how many (metadata of the memory log, never a memory). */
  shown: (sessionId: string) => Promise<{ projectId: number; memories: number }[]>;
  /** A stored session's name and owner; undefined when it is gone. */
  sessionOf: (id: string) => Promise<{ name: string; owner: string | null } | undefined>;
  reads: AdminReads;
  now: () => number;
  /** Open consoles read their notices again. */
  changed: () => void;
  /** The Admin log line of a read; its text holds the Admin, the project and what, never any content. */
  log: (kind: string, detail: string, actor: string) => Promise<void>;
}

export class ProjectReads {
  private readonly shown = new Map<string, { at: number; list: { projectId: number; memories: number }[] }>();
  private readonly logged = new Map<string, number>();

  constructor(private readonly d: ProjectReadDeps) {
    d.reads.resolveProject = (thread) => this.subjectOf(thread);
    d.reads.onSessionRead = (viewer, kind, session) => this.session(viewer, kind, session);
  }

  /** Whom a read of this project tells: its maintainers, and with none its members and the other Admins; never the Admin who reads. */
  async told(projectId: number, reader: number | null): Promise<{ people: number[]; empty: boolean }> {
    const { people, projects } = this.d.storage;
    const ids = new Set<number>();
    for (let page = 1; ; page++) {
      const got = await projects.maintainersOf(projectId, { page, pageSize: MAX_PAGE_SIZE });
      for (const m of got.rows) ids.add(m.id);
      if (page * got.pageSize >= got.total) break;
    }
    let empty = false;
    if (ids.size === 0) {
      empty = true;
      for (const groupId of await projects.assignedGroupIds(projectId)) {
        for (let page = 1; ; page++) {
          const got = await people.membersOfGroup(groupId, { page, pageSize: MAX_PAGE_SIZE });
          for (const m of got.rows) if (m.revokedAt === null) ids.add(m.id);
          if (page * got.pageSize >= got.total) break;
        }
      }
      const admins = await people.administratorsGroupId();
      if (admins !== null) {
        for (let page = 1; ; page++) {
          const got = await people.membersOfGroup(admins, { page, pageSize: MAX_PAGE_SIZE });
          for (const m of got.rows) if (m.revokedAt === null) ids.add(m.id);
          if (page * got.pageSize >= got.total) break;
        }
      }
    }
    if (reader !== null) ids.delete(reader);
    return { people: [...ids].sort((a, b) => a - b), empty };
  }

  private async wordsOf(projectId: number, w: ProjectWhat): Promise<ProjectWords | null> {
    const project = await this.d.storage.projects.get(projectId);
    if (!project) return null;
    if (w.kind !== 'session') return { project: project.name };
    const row = await this.d.sessionOf(w.sessionId);
    const shown = (await this.shownOf(w.sessionId)).find((x) => x.projectId === projectId)?.memories;
    return { project: project.name, session: row?.name ?? '', owner: row?.owner ?? 'someone', ...(shown === undefined ? {} : { shown }) };
  }

  private async shownOf(sessionId: string): Promise<{ projectId: number; memories: number }[]> {
    const now = this.d.now();
    const hit = this.shown.get(sessionId);
    if (hit && now >= hit.at && now - hit.at < SHOWN_CACHE_MS) return hit.list;
    const list = await this.d.shown(sessionId);
    if (!this.shown.has(sessionId) && this.shown.size >= MAX_SHOWN_CACHED) this.shown.delete(this.shown.keys().next().value as string);
    this.shown.set(sessionId, { at: now, list });
    return list;
  }

  /** What a thread of these reads says and whom it tells, from the project's maintainers now; for a read the server noted before a restart. */
  private async subjectOf(thread: string): Promise<ReadSubject | null> {
    const p = parseProjectThread(thread);
    if (!p) return null;
    const words = await this.wordsOf(p.projectId, p.what);
    if (!words) return null;
    const told = await this.told(p.projectId, null);
    return readSubject('pmem', thread, projectPhrase(p.what, words, true), { ids: told.people });
  }

  /**
   * An Admin reads `what` of a project. Records it first and tells the maintainers when the Admin is not a member of the project; a member is a maintainer, so the read is only logged. A read that cannot be
   * recorded is not made: this rejects. `ping` keeps an open read live. Returns whether anyone is told.
   */
  async note(viewer: ChatViewer, projectId: number, what: ProjectWhat, ping = false): Promise<{ told: boolean }> {
    if (!viewer.admin || viewer.personId === null) return { told: false };
    const words = await this.wordsOf(projectId, what);
    if (!words) return { told: false };
    if (await this.d.storage.projects.memberOf(projectId, viewer.personId)) {
      await this.logMember(viewer, projectId, what, words);
      return { told: false };
    }
    const thread = projectThread(projectId, what);
    const who = await this.told(projectId, viewer.personId);
    const subject = readSubject('pmem', thread, projectPhrase(what, words, true), { ids: who.people });
    const got = await this.d.reads.noteProject(viewer, subject, ping);
    if (got.changed) this.d.changed();
    if (got.started && !ping) await this.d.log('project_memory_read', `${viewer.actor} ${projectPhrase(what, words, false)}, not being a member${who.empty ? ' (it has no maintainer, so its members and the other Admins are told)' : ''}`, viewer.actor);
    return { told: who.people.length > 0 };
  }

  /** A member Admin's read is in the Admin log and tells no one (DECISIONS 82), at most once in half an hour for the same read. */
  private async logMember(viewer: ChatViewer, projectId: number, what: ProjectWhat, words: ProjectWords): Promise<void> {
    const key = `${viewer.personId}|${projectThread(projectId, what)}`;
    const now = this.d.now();
    const last = this.logged.get(key);
    if (last !== undefined && now - last < LOGGED_EVERY_MS) return;
    this.logged.delete(key);
    if (this.logged.size >= MAX_LOGGED) this.logged.delete(this.logged.keys().next().value as string);
    this.logged.set(key, now);
    await this.d.log('project_memory_read', `${viewer.actor} ${projectPhrase(what, words, false)}, as a maintainer`, viewer.actor);
  }

  /** An Admin read the content of a person's session: the maintainers of each project it was shown memories of are told, unless the Admin is a member of that project. */
  private async session(viewer: ChatViewer, kind: SessionReadKind | 'replay', session: { id: string; name: string; owner: string | null; owner_id: number | null }): Promise<void> {
    if (!viewer.admin || viewer.personId === null) return;
    for (const s of await this.shownOf(session.id)) await this.note(viewer, s.projectId, { kind: 'session', read: kind, sessionId: session.id });
  }

  /** An Admin's reads of projects that this person is told of, for the lower-right notice: live and ended, with their words. */
  async readsOf(personId: number): Promise<{ live: ProjectReadView[]; ended: ProjectReadView[] }> {
    const got = await this.d.reads.projectReadsOf(personId);
    const view = async (r: (typeof got.live)[number], live: boolean): Promise<ProjectReadView[]> => {
      const p = parseProjectThread(r.thread);
      const words = p ? await this.wordsOf(p.projectId, p.what) : null;
      if (!p || !words) return [];
      return [{
        thread: r.thread, projectId: p.projectId, project: words.project, admin: r.admin, startedAt: r.startedAt, until: r.lastSeenAt + this.d.reads.liveMs, endedAt: r.lastSeenAt, severity: live ? 'critical' : 'info',
        text: `${readerWho(r.admin)} ${projectPhrase(p.what, words, live)}.`,
      }];
    };
    return { live: (await Promise.all(got.live.map((r) => view(r, true)))).flat(), ended: (await Promise.all(got.ended.map((r) => view(r, false)))).flat() };
  }

  /** The person closes the notice of one read that ended. True when it was theirs and unseen. */
  async seen(personId: number, thread: string, admin: string, startedAt: number): Promise<boolean> {
    if (parseProjectThread(thread) === null) return false;
    const n = await this.d.reads.seenRecord(personId, thread, admin, startedAt);
    if (n) this.d.changed();
    return n > 0;
  }
}

export interface ProjectReadView {
  thread: string;
  projectId: number;
  project: string;
  admin: string;
  startedAt: number;
  /** For a live read: when it lapses unless the Admin reads on. */
  until: number;
  /** For an ended read: when the Admin last read. */
  endedAt: number;
  severity: 'critical' | 'info';
  text: string;
}
