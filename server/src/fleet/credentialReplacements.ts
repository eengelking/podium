// A replaced credential is told (#1434, SPEC 13.13, DECISIONS 82). Rotate token, Issue new token and Reissue config show the new credential to the Admin, who could then be that person: so each is recorded, with the
// people told of it (the person, and the maintainers of the projects they are in), before the credential is handed over, and the person's reporter sessions show a callout of it, to the person only and never to the model.
// The first console sign-in and the first reporter connection with the new credential are marked once. Nothing here holds the credential, and nothing removes a record: the person's history is the store's `credentialHistory`.
import type { AdminNotice } from './chatAdminNotices.js';
import { foldInfo } from './noticeFold.js';
import type { CredentialKind, CredentialNotice, CredentialUse, Storage } from '../storage/types.js';

/** A notice is owed this long, and the history keeps the record after it. */
const OWED_MS = 30 * 86_400_000;
/** The lines a session is shown at most; the rest is counted. */
const LINES = 3;
/** How much of the person's notices one look at the store reads. */
const READ = 40;
/** A name is cut here in a line, so the longest line fits a reporter's 300 characters. */
const NAME_CUT = 40;
/** The most people the two caches below hold; a new one past it drops the oldest, as the sign-ins do (`MAX_SIGN_INS`). */
const MAX_TRACKED = 1000;
/** How long one look at what a person is owed is reused, so a report every few seconds does not read it every time. */
const CACHE_MS = 15_000;
/** The most projects, and the most people of each, looked at to find the maintainers to tell. */
const MAX_PROJECTS = 50;
const MAX_TOLD = 200;
const PAGE = 100;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `Nov 26 at 2:02 PM UTC`: the server does not know the person's time zone, so it tells the time in UTC and names the zone. */
export function utcStamp(at: number): string {
  const d = new Date(at);
  const h = d.getUTCHours();
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} at ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} UTC`;
}

/**
 * A sentence with a time in it, and where the time is. The sentence is whole, with the time in UTC, so a reporter that knows nothing of `span` shows it as it is. A newer reporter replaces
 * exactly `text.slice(span[0], span[1])` with the notice's `at` in its machine's own time. The span is a position, never a marker found in the text, so a name that looks like one cannot move it.
 */
function timed(before: string, at: number, after: string): { text: string; span: [number, number] } {
  const stamp = utcStamp(at);
  return { text: `${before}${stamp}${after}`, span: [before.length, before.length + stamp.length] };
}

const cut = (name: string): string => (name.length > NAME_CUT ? `${name.slice(0, NAME_CUT - 1)}…` : name);

/** Who did it: the admin secret is "Admin" alone, as the console words it, and a person who is an Admin is "Dana (an Admin)". The console (`CredentialHistory.tsx`) and the reporter's refusal (`plugin/core/tls/problems.ts`) keep the same rule. */
const isSecret = (name: string): boolean => name.trim().toLowerCase() === 'admin';
export const adminWho = (name: string): string => (isSecret(name) ? 'Admin' : `${cut(name)} (an Admin)`);
const adminCalled = (name: string): string => (isSecret(name) ? 'Admin' : cut(name));

/** What the Admin did, after "Dana (an Admin) ", for the person ("you") or for another's name. */
const did = (kind: CredentialKind, whose: string): string =>
  kind === 'token_rotated' ? `rotated ${whose === 'you' ? 'your' : `${cut(whose)}’s`} console token` : kind === 'token_issued' ? `issued ${whose} a new console token` : `reissued ${whose === 'you' ? 'your' : `${cut(whose)}’s`} reporter config`;

/** "a", "a and b", "a, b and c", "a, b, c and 2 more": the projects a maintainer is told of, at most three named. */
export function projectList(names: readonly string[]): string {
  const shown = names.slice(0, 3).map(cut);
  if (names.length > 3) return `${shown.join(', ')} and ${names.length - 3} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : (shown[0] ?? '');
}

/** The sentences the person and a maintainer are told, each with where its time is. The console words them the same way, with its own time. */
const credentialWords = {
  /** To the person: who, what, when, and what to do. */
  own: (n: Pick<CredentialNotice, 'byName' | 'kind' | 'at'>) => timed(`${adminWho(n.byName)} ${did(n.kind, 'you')} on `, n.at, ` and was shown it. If you did not expect this, ask ${adminCalled(n.byName)}. It stays in your credential history.`),
  /** To a maintainer of the projects the person is in. */
  maintainer: (n: Pick<CredentialNotice, 'byName' | 'kind' | 'personName' | 'at'>, projects: readonly string[]) =>
    timed(`${adminWho(n.byName)} ${did(n.kind, n.personName)} on `, n.at, ` and was shown it. ${projects.length ? `You maintain ${projectList(projects)}.` : `You maintain a project ${cut(n.personName)} is in.`}`),
  /** The first use of the new credential. */
  first: (n: Pick<CredentialNotice, 'kind' | 'firstUsedDetail' | 'firstUsedAt'>, whose: string) => {
    const prefix = whose === 'you' ? '' : `${cut(whose)}: `;
    const the = prefix ? 'the' : 'The';
    return n.kind === 'config_reissued'
      ? timed(`${prefix}${the} new certificate first connected on `, n.firstUsedAt ?? 0, `${n.firstUsedDetail ? `, from ${cut(n.firstUsedDetail)}` : ''}.`)
      : timed(`${prefix}${the} new console token was first used to sign in on `, n.firstUsedAt ?? 0, '.');
  },
};

/** A notice owed to a person, with the projects they are told it for: those they maintain that the person it was done to is in. Empty for their own. */
export type OwedNotice = CredentialNotice & { projects: string[] };

export class CredentialReplacements {
  private readonly pending = new Map<number, Record<CredentialUse, boolean>>();
  private readonly owed = new Map<number, { at: number; rows: OwedNotice[] }>();

  /** `changed` is called when what a console shows may have moved, so open consoles read again. */
  constructor(
    private readonly storage: Pick<Storage, 'credentialHistory' | 'projects'>,
    private readonly now: () => number,
    private readonly changed: () => void = () => {},
    private readonly cap = MAX_TRACKED,
  ) {}

  /** Keeps one more entry, and drops the oldest when the cache is full, as the sign-ins do. */
  private remember<V>(map: Map<number, V>, key: number, value: V): void {
    if (!map.has(key) && map.size >= this.cap) map.delete(map.keys().next().value as number);
    map.set(key, value);
  }

  /** The people to tell: the person and the maintainers of the projects they are in, never the Admin who did it. */
  private async toldOf(admin: { id: number | null }, personId: number): Promise<number[]> {
    const told = new Set<number>([personId]);
    const projects = (await this.storage.projects.projectsOf(personId)).slice(0, MAX_PROJECTS);
    for (const p of projects) {
      for (let page = 1; told.size < MAX_TOLD; page++) {
        const got = await this.storage.projects.maintainersOf(p.id, { page, pageSize: PAGE, sort: 'name' });
        for (const m of got.rows) told.add(m.id);
        if (page * PAGE >= got.total) break;
      }
    }
    if (admin.id !== null) told.delete(admin.id);
    return [...told].slice(0, MAX_TOLD);
  }

  /**
   * An Admin replaced a person's credential. Records it, with the people told, so none is handed over unrecorded, and returns what to call once the step that holds the record has committed: it
   * drops what was cached and tells the open consoles. Neither is done before the commit, so a read during the step cannot leave a list without the new row, and a step that rolls back tells no one.
   * `fingerprintReplaced` is the certificate a reissue ended, so a reporter still on it can be told why it is refused.
   */
  async replaced(admin: { name: string; id: number | null }, person: { id: number; name: string }, kind: CredentialKind, fingerprintReplaced?: string): Promise<() => void> {
    await this.storage.credentialHistory.record({ personId: person.id, kind, at: this.now(), byName: admin.name, byId: admin.id, fingerprintReplaced, toldIds: await this.toldOf(admin, person.id) });
    return () => {
      this.pending.delete(person.id);
      this.owed.clear();
      this.changed();
    };
  }

  /**
   * The new credential was used: a console sign-in with a token, or a reporter connecting with a certificate. Marks the first use of the person's newest replacement that has none.
   * What is pending is remembered, so a person with nothing to mark costs one read, and every later report none.
   */
  async firstUse(personId: number, use: CredentialUse, detail: string | null): Promise<void> {
    let p = this.pending.get(personId);
    if (!p) {
      p = await this.storage.credentialHistory.pending(personId);
      this.remember(this.pending, personId, p);
    }
    if (!p[use]) return;
    if (await this.storage.credentialHistory.markFirstUse(personId, use, this.now(), detail)) {
      this.owed.clear();
      this.changed();
    }
    this.pending.delete(personId);
  }

  /** What the person is owed: their own and those of the people in projects they maintain, newest first, from the last 30 days. Reused for a few seconds. */
  async owedTo(personId: number): Promise<OwedNotice[]> {
    const now = this.now();
    const hit = this.owed.get(personId);
    if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.rows;
    const told = (await this.storage.credentialHistory.toldTo(personId, now - OWED_MS, READ)).filter((r) => !(r.byId !== null && r.byId === personId));
    // The projects are worked out now, for this reader, and are not stored: those they maintain that the person is a member of.
    const others = told.filter((r) => r.personId !== personId);
    const maintained = others.length ? new Set((await this.storage.projects.projectsOf(personId)).filter((p) => p.maintainer).map((p) => p.id)) : new Set<number>();
    const of = new Map<number, string[]>();
    for (const id of new Set(others.map((r) => r.personId))) of.set(id, (await this.storage.projects.projectsOf(id)).filter((p) => maintained.has(p.id)).map((p) => p.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    const rows = told.map((r): OwedNotice => ({ ...r, projects: of.get(r.personId) ?? [] }));
    this.remember(this.owed, personId, { at: now, rows });
    return rows;
  }

  /**
   * The callouts of a person's reporter sessions: what was done, then the first use. Each has one id, so a reporter shows it once however many reports carry it. Oldest first like every list of
   * callouts. A replacement is never folded (#1686); first-use lines past the room three lines leave are counted in a last line that points to My reporters.
   */
  async noticesFor(personId: number): Promise<AdminNotice[]> {
    return foldInfo(await this.callouts(personId), LINES, 'cr', (n) => `${n} more first uses of new credentials are listed on My reporters.`);
  }

  /** Every callout, before the information lines are folded. */
  async callouts(personId: number): Promise<AdminNotice[]> {
    const lines: AdminNotice[] = [];
    for (const r of await this.owedTo(personId)) {
      const mine = r.personId === personId;
      // The severities are the console's (`CredentialHistory.tsx`): the replacement is a warning, its first use information.
      lines.push({ id: `cr-${r.id}`, at: r.at, ...(mine ? credentialWords.own(r) : credentialWords.maintainer(r, r.projects)), severity: 'warning' });
      if (r.firstUsedAt !== null) lines.push({ id: `cr-first-${r.id}`, at: r.firstUsedAt, ...credentialWords.first(r, mine ? 'you' : r.personName), severity: 'info' });
    }
    return lines;
  }

  /** Who replaced the certificate with this fingerprint, and when; null for one never replaced. */
  async replacedCert(fingerprint: string): Promise<{ by: string; at: number } | null> {
    const r = await this.storage.credentialHistory.replacedCert(fingerprint);
    return r ? { by: r.byName, at: r.at } : null;
  }
}
