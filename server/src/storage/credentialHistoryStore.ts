// The record of replaced credentials (#1434, SPEC 13.13): who replaced a person's token or reporter certificate, when, whom it was told to, and the first use of the new one.
// The logic is once, here, for every adapter. An adapter writes `CredentialHistoryDb`, one plain query for each method below, and `credentialHistoryStoreOver` builds the store from it.
// Nothing here names a database. Nothing removes or rewrites a row: the one update is the first-use mark, which only ever fills a blank, and a row goes with its person (a foreign key).
import { randomUUID } from 'node:crypto';
import { CREDENTIAL_KINDS, type CredentialHistoryApi, type CredentialKind, type CredentialNotice, type CredentialReplacement, type CredentialUse } from './types.js';
import { pageIn } from './projectRows.js';

export interface DbReplacement {
  id: string;
  person_id: number;
  kind: string;
  t: number;
  by_name: string;
  by_id: number | null;
  fingerprint_replaced: string | null;
  first_used_at: number | null;
  first_used_detail: string | null;
}
export interface DbNotice extends DbReplacement {
  person_name: string;
}

/** The kinds a use of each sort marks: a console sign-in is a token's, a reporter connection a config's. */
const KINDS_OF: Record<CredentialUse, readonly [CredentialKind, CredentialKind]> = { console: ['token_rotated', 'token_issued'], reporter: ['config_reissued', 'config_reissued'] };

/** The queries the store needs. Every list is ordered newest first, ending on `seq`, the database's own insertion order, so a tie on the time reads the same on every database and a generated id never decides it. */
export interface CredentialHistoryDb {
  insert(r: DbReplacement): Promise<void>;
  /** Names a person as told of a replacement; once for each pair. */
  insertTold(replacementId: string, personId: number): Promise<void>;
  /** The person's newest replacement of these kinds, marked or not, undefined when there is none. Only the newest can have been used: an older one was ended by it. */
  newest(personId: number, kinds: readonly [string, string]): Promise<{ id: string; first_used_at: number | null } | undefined>;
  /** Fills the first-use blank of a row. Zero when it was already filled, so a mark is never overwritten. */
  markFirstUse(id: string, at: number, detail: string | null): Promise<number>;
  /** The person's replacements, newest first. */
  page(personId: number, limit: number, offset: number): Promise<DbReplacement[]>;
  count(personId: number): Promise<number>;
  /** What the person was told of since the time, newest first, with the name of the person it was done to. */
  toldSince(personId: number, since: number, limit: number): Promise<DbNotice[]>;
  byFingerprint(fingerprint: string): Promise<DbReplacement | undefined>;
}

const FINGERPRINT_MAX = 128;
const NAME_MAX = 200;

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};

const replacement = (r: DbReplacement): CredentialReplacement => ({
  id: r.id,
  personId: r.person_id,
  kind: r.kind as CredentialKind,
  at: r.t,
  byName: r.by_name,
  byId: r.by_id,
  fingerprintReplaced: r.fingerprint_replaced,
  firstUsedAt: r.first_used_at,
  firstUsedDetail: r.first_used_detail,
});

export function credentialHistoryStoreOver(db: CredentialHistoryDb): CredentialHistoryApi {
  return {
    async record(r) {
      if (!(CREDENTIAL_KINDS as readonly string[]).includes(r.kind)) throw new RangeError('A replaced credential is a token rotated, a token issued or a config reissued');
      checkTime(r.at);
      const row: DbReplacement = {
        id: r.id ?? randomUUID(),
        person_id: r.personId,
        kind: r.kind,
        t: r.at,
        by_name: r.byName.slice(0, NAME_MAX),
        by_id: r.byId,
        fingerprint_replaced: r.fingerprintReplaced ? r.fingerprintReplaced.slice(0, FINGERPRINT_MAX) : null,
        first_used_at: null,
        first_used_detail: null,
      };
      await db.insert(row);
      for (const id of new Set(r.toldIds)) await db.insertTold(row.id, id);
      return replacement(row);
    },
    async markFirstUse(personId, use, at, detail) {
      checkTime(at);
      const row = await db.newest(personId, KINDS_OF[use]);
      return row && row.first_used_at === null ? (await db.markFirstUse(row.id, at, detail === null ? null : detail.slice(0, NAME_MAX))) > 0 : false;
    },
    async pending(personId) {
      const blank = async (use: CredentialUse): Promise<boolean> => (await db.newest(personId, KINDS_OF[use]))?.first_used_at === null;
      return { console: await blank('console'), reporter: await blank('reporter') };
    },
    async listFor(personId, o) {
      const { page, pageSize } = pageIn(o);
      const total = await db.count(personId);
      const rows = (await db.page(personId, pageSize, (page - 1) * pageSize)).map(replacement);
      return { total, page, pageSize, rows };
    },
    async toldTo(personId, since, limit) {
      checkTime(since);
      return (await db.toldSince(personId, since, Math.max(1, Math.min(Math.trunc(limit), 100)))).map((r): CredentialNotice => ({ ...replacement(r), personName: r.person_name }));
    },
    async replacedCert(fingerprint) {
      const r = await db.byFingerprint(fingerprint.slice(0, FINGERPRINT_MAX));
      return r ? replacement(r) : undefined;
    },
  };
}
