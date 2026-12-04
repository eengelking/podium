// A replaced credential is told (#1434, SPEC 13.13, DECISIONS 82). Rotate token, Issue new token and Reissue config show the new credential to the Admin, who could then be that person: so each is recorded, with the
// people told of it (the person, and the maintainers of the projects they are in), before the credential is handed over, and the person's reporter sessions show a callout of it, to the person only and never to the model.
// The first console sign-in and the first reporter connection with the new credential are marked once. Nothing here holds the credential, and nothing removes a record: the person's history is the store's `credentialHistory`.
import type { AdminNotice } from './chatAdminNotices.js';
import { codeOf } from './requestReads.js';
import type { CredentialKind, CredentialNotice, CredentialUse, Storage } from '../storage/types.js';

/** A notice is owed this long, and the history keeps the record after it. */
export const OWED_MS = 30 * 86_400_000;
/** The lines a session is shown at most; the rest is counted. */
const LINES = 3;
/** How much of the person's notices one look at the store reads. */
const READ = 40;
/** A name is cut here in a line, so the longest line fits a reporter's 300 characters. */
const NAME_CUT = 40;
/** How long one look at what a person is owed is reused, so a report every few seconds does not read it every time. */
const CACHE_MS = 15_000;
/** The most projects, and the most people of each, looked at to find the maintainers to tell. */
const MAX_PROJECTS = 50;
const MAX_TOLD = 200;
const PAGE = 100;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number): string => String(n).padStart(2, '0');
/** `Nov 30 at 14:02 UTC`: the server does not know the person's time zone, so it says which one it used. */
export function utcStamp(at: number): string {
  const d = new Date(at);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} at ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}
const cut = (name: string): string => (name.length > NAME_CUT ? `${name.slice(0, NAME_CUT - 1)}…` : name);

/** What the Admin did, after "Dana (an Admin) ", for the person ("you") or for another's name. */
const did = (kind: CredentialKind, whose: string): string =>
  kind === 'token_rotated' ? `rotated ${whose === 'you' ? 'your' : `${cut(whose)}’s`} console token` : kind === 'token_issued' ? `issued ${whose} a new console token` : `reissued ${whose === 'you' ? 'your' : `${cut(whose)}’s`} reporter config`;

/** The sentences the person, a maintainer and a refused reporter are told. The same words are drawn in the console. */
export const credentialWords = {
  /** To the person: who, what, when, and what to do. */
  own: (n: Pick<CredentialNotice, 'byName' | 'kind' | 'at'>): string => `${cut(n.byName)} (an Admin) ${did(n.kind, 'you')} on ${utcStamp(n.at)} and was shown it. If you did not expect this, ask ${cut(n.byName)}. It stays in your credential history.`,
  /** To a maintainer of a project the person is in. */
  maintainer: (n: Pick<CredentialNotice, 'byName' | 'kind' | 'at' | 'personName'>): string => `${cut(n.byName)} (an Admin) ${did(n.kind, n.personName)} on ${utcStamp(n.at)} and was shown it. You maintain a project ${cut(n.personName)} is in.`,
  /** The first use of the new credential. */
  first: (n: Pick<CredentialNotice, 'kind' | 'firstUsedAt' | 'firstUsedDetail'>, whose: string): string => {
    const prefix = whose === 'you' ? '' : `${cut(whose)}: `;
    const at = utcStamp(n.firstUsedAt ?? 0);
    return n.kind === 'config_reissued'
      ? `${prefix}${prefix ? 'the' : 'The'} new certificate first connected on ${at}${n.firstUsedDetail ? `, from ${cut(n.firstUsedDetail)}` : ''}.`
      : `${prefix}${prefix ? 'the' : 'The'} new console token was first used to sign in on ${at}.`;
  },
  /** What a reporter holding the old certificate is told when it is refused. */
  refusal: (by: string, at: number): string => `this certificate was replaced by ${cut(by)} (an Admin) on ${utcStamp(at)}`,
};

export class CredentialReplacements {
  private readonly pending = new Map<number, Record<CredentialUse, boolean>>();
  private readonly owed = new Map<number, { at: number; rows: CredentialNotice[] }>();

  /** `changed` is called when what a console shows may have moved, so open consoles read again. */
  constructor(
    private readonly storage: Pick<Storage, 'credentialHistory' | 'projects'>,
    private readonly now: () => number,
    private readonly changed: () => void = () => {},
  ) {}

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
   * An Admin replaced a person's credential. Records it first, with the people told, so none is handed over unrecorded; the caller shows the new credential only after this resolves.
   * `fingerprintReplaced` is the certificate a reissue ended, so a reporter still on it can be told why it is refused.
   */
  async replaced(admin: { name: string; id: number | null }, person: { id: number; name: string }, kind: CredentialKind, fingerprintReplaced?: string): Promise<void> {
    await this.storage.credentialHistory.record({ personId: person.id, kind, at: this.now(), byName: admin.name, byId: admin.id, fingerprintReplaced, toldIds: await this.toldOf(admin, person.id) });
    this.pending.delete(person.id);
    this.owed.clear();
    this.changed();
  }

  /**
   * The new credential was used: a console sign-in with a token, or a reporter connecting with a certificate. Marks the first use of the person's newest replacement that has none.
   * What is pending is remembered, so a person with nothing to mark costs one read, and every later report none.
   */
  async firstUse(personId: number, use: CredentialUse, detail: string | null): Promise<void> {
    let p = this.pending.get(personId);
    if (!p) {
      p = await this.storage.credentialHistory.pending(personId);
      this.pending.set(personId, p);
    }
    if (!p[use]) return;
    if (await this.storage.credentialHistory.markFirstUse(personId, use, this.now(), detail)) {
      this.owed.clear();
      this.changed();
    }
    this.pending.delete(personId);
  }

  /** What the person is owed: their own and those of the people in projects they maintain, newest first, from the last 30 days. Reused for a few seconds. */
  async owedTo(personId: number): Promise<CredentialNotice[]> {
    const now = this.now();
    const hit = this.owed.get(personId);
    if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.rows;
    const rows = (await this.storage.credentialHistory.toldTo(personId, now - OWED_MS, READ)).filter((r) => !(r.byId !== null && r.byId === personId));
    this.owed.set(personId, { at: now, rows });
    return rows;
  }

  /**
   * The callouts of a person's reporter sessions: what was done, then the first use. Each has one id, so a reporter shows it once however many reports carry it. At most three lines, newest
   * kept, oldest first like every list of callouts, and the last says how many more wait on My reporters, so none is silently dropped.
   */
  async noticesFor(personId: number): Promise<AdminNotice[]> {
    const lines: AdminNotice[] = [];
    for (const r of await this.owedTo(personId)) {
      const mine = r.personId === personId;
      lines.push({ id: `cr-${r.id}`, at: r.at, text: mine ? credentialWords.own(r) : credentialWords.maintainer(r) });
      if (r.firstUsedAt !== null) lines.push({ id: `cr-first-${r.id}`, at: r.firstUsedAt, text: credentialWords.first(r, mine ? 'you' : r.personName) });
    }
    lines.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    if (lines.length <= LINES) return lines.reverse();
    const shown = lines.slice(0, LINES - 1);
    const rest = lines.slice(LINES - 1);
    shown.reverse();
    shown.push({ id: `cr-more-${rest.length}-${codeOf(rest.map((l) => l.id).join('|'))}`, at: rest[0]!.at, text: `${rest.length} more replaced credentials are listed on My reporters.` });
    return shown;
  }

  /** Who replaced the certificate with this fingerprint, and when; null for one never replaced. */
  async replacedCert(fingerprint: string): Promise<{ by: string; at: number } | null> {
    const r = await this.storage.credentialHistory.replacedCert(fingerprint);
    return r ? { by: r.byName, at: r.at } : null;
  }
}
