// People, their tokens, groups, the admin log and server settings (issue #36). All statements are parameterized.
// A token is returned once, at creation or rotation, and never stored; see tokens.ts.
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { newPersonToken, parsePersonToken, tokenMatches } from '../../fleet/tokens.js';
import { stripFormat } from '../peerText.js';
import { personKeyOf } from '../../fleet/peerTypes.js';
import { FLAG_PREFIX, isFlagOfPerson, withoutPerson } from '../chatRows.js';
import { groupNameOf } from '../groupNames.js';
import { removePersonOf } from './conversations.js';
import { dropPinsOf } from './chatPins.js';
import { ensureChannel, ensureChannelsOf } from './groupChannels.js';
import {
  PeopleError, checkTime, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE, ADMIN_OWNER, ADMINISTRATORS_GROUP, ADMIN_SECRET_ACTOR, nameKey,
  SERVER_CHANGE, PEOPLE_SORTS, GROUP_SORTS, ARCHIVED_CHANNEL_SORTS, MACHINE_SORTS, MEMBER_SORTS, MAX_GROUP_IDS, sortOf, searchOf, pickLimit, groupIdList,
  lastAdministratorWords, LAST_ADMINISTRATORS_DELETE_WORDS, REVOKED_GROUPS_WORDS,
  type ArchivedChannelRow, type ChannelDeleteRequest, type ChannelDeleteResult, type GroupRenameRow, type PersonRow, type PersonListRow, type PersonMembership, type PersonGroupRow, type MachineRow, type GroupListRow, type GroupSummary,
  type GroupPick, type PersonPick, type Picks, type GroupNotice, type MembershipChangeRow, type MembershipResult, type ChangeBy, type ListIn,
  type LogRow, type Paged, type PageIn,
} from '../rows.js';
import { ARCHIVED_BY, ARCHIVED_COLS, ARCHIVED_FROM, ARCHIVED_WHERE, NO_PERSON, renameNames, toArchivedChannel, type DbArchivedChannel, type NoticeAction } from '../groupChannelRows.js';
import { nameBeforeArchive } from '../channelDeleteRows.js';
import { SETTLE_ASKS } from './projects.js';
import { acknowledgeNotice, forgetNotices, noticesOwed, recordTold } from './groupNotices.js';
import { answerChannelDelete, cancelChannelDelete, clearForUnarchive, expireChannelDeletes, getChannelDelete, requestChannelDelete, requestsOf } from './channelDelete.js';

/** How long a machine stays in a person's list without reporting, and how many are kept (#379). */
const MACHINE_MAX_AGE_MS = 30 * 86_400_000;
const MACHINES_KEPT = 10;
const NAME_MAX = 48;

/** Page and size clamped to what the Admin API allows. */
export function clampPage(p: Partial<PageIn>): PageIn {
  const size = Math.trunc(Number(p.pageSize));
  const page = Math.trunc(Number(p.page));
  return {
    page: Number.isFinite(page) && page >= 1 ? Math.min(page, 1_000_000) : 1,
    pageSize: Number.isFinite(size) && size >= 1 ? Math.min(size, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE,
  };
}

function cleanName(raw: string, max: number, what: string): string {
  // Format characters draw nothing, so they are dropped (#1051); the line separators U+0085, U+2028 and U+2029 are refused with the control characters.
  const name = stripFormat(raw).trim().replace(/ +/g, ' ');
  // eslint-disable-next-line no-control-regex
  if (name.length < 1 || name.length > max || /[\u0000-\u001f\u007f\u0085\p{Zl}\p{Zp}]/u.test(name)) {
    throw new PeopleError('invalid', `${what} must be 1 to ${max} characters, with no control characters`);
  }
  return name;
}

const escapeLike = (q: string): string => q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);
/** Escapes LIKE wildcards so a search for `%` finds a literal percent sign and not everything. */
export function likeTerm(q: string): string {
  return `%${escapeLike(q)}%`;
}

interface DbPerson {
  id: number;
  name: string;
  key_id: string;
  token_hash: string;
  created_at: number;
  rotated_at: number | null;
  revoked_at: number | null;
  last_report_at: number | null;
}
const toPerson = (r: DbPerson): PersonRow => ({
  id: r.id,
  name: r.name,
  keyId: r.key_id,
  tokenHash: r.token_hash,
  createdAt: r.created_at,
  rotatedAt: r.rotated_at,
  revokedAt: r.revoked_at,
  lastReportAt: r.last_report_at,
});

/** What `PersonMembership` reads of the person `p`; `:admins` is the Administrators group's id. */
const MEMBERSHIP = `(SELECT COUNT(*) FROM person_groups c JOIN groups cg ON cg.id = c.group_id WHERE c.person_id = p.id AND cg.archived_at IS NULL) AS group_count,
  (SELECT COUNT(*) FROM person_groups a WHERE a.person_id = p.id AND a.group_id = :admins) AS admin_count,
  (SELECT MIN(g.name) FROM person_groups o JOIN groups g ON g.id = o.group_id WHERE o.person_id = p.id AND o.group_id <> :admins AND g.archived_at IS NULL) AS other_name`;
interface DbMembership {
  group_count: number;
  admin_count: number;
  other_name: string | null;
}
const toMembership = (r: DbMembership): Pick<PersonMembership, 'groupCount' | 'inAdministrators' | 'soleOtherGroup'> => ({
  groupCount: r.group_count,
  inAdministrators: r.admin_count > 0,
  soleOtherGroup: r.group_count - r.admin_count === 1 ? r.other_name : null,
});

/** What each list can be sorted by, as the value its rows are ordered on. A value that is missing sorts before every other, so no NULL is left to place. */
const PEOPLE_BY: Record<(typeof PEOPLE_SORTS)[number], string> = {
  name: 'p.name_lower',
  groups: '(SELECT COUNT(*) FROM person_groups s JOIN groups sg ON sg.id = s.group_id WHERE s.person_id = p.id AND sg.archived_at IS NULL)',
  machines: '(SELECT COUNT(*) FROM person_machines s WHERE s.person_id = p.id)',
  // The certificate the console shows: the newest that is not revoked. A person with none sorts first.
  cert: 'COALESCE((SELECT s.not_after FROM person_certificates s WHERE s.person_id = p.id AND s.revoked_at IS NULL ORDER BY s.issued_at DESC, s.seq DESC LIMIT 1), -1)',
  token: 'CASE WHEN p.revoked_at IS NULL THEN 0 ELSE 1 END',
  last: 'COALESCE(p.last_report_at, -1)',
};
const GROUP_BY: Record<(typeof GROUP_SORTS)[number], string> = {
  name: 'g.name_lower',
  count: '(SELECT COUNT(*) FROM person_groups s WHERE s.group_id = g.id)',
};
const MEMBER_BY: Record<(typeof MEMBER_SORTS)[number], string> = {
  name: 'p.name_lower',
  token: 'CASE WHEN p.revoked_at IS NULL THEN 0 ELSE 1 END',
};
const MACHINE_BY: Record<(typeof MACHINE_SORTS)[number], string> = { name: 'lower(machine)', seen: 'last_seen_at' };
const direction = (dir: string | undefined): 'ASC' | 'DESC' => (dir === 'desc' ? 'DESC' : 'ASC');

/** An archived group is in no list: it looks deleted to everyone (#1486). */
const LIVE = 'g.archived_at IS NULL';

/** The columns of `GroupListRow` for the group `g`. */
const GROUP_COUNTS = `g.id AS id, g.name AS name, g.created_at AS created_at,
  (SELECT COUNT(*) FROM person_groups c WHERE c.group_id = g.id) AS member_count,
  (SELECT COUNT(*) FROM person_groups a JOIN people p ON p.id = a.person_id WHERE a.group_id = g.id AND p.revoked_at IS NULL) AS active_count,
  (SELECT COUNT(*) FROM gchannels h WHERE h.id = g.id) AS channel_count`;
interface DbGroupCounts {
  id: number;
  name: string;
  created_at: number;
  member_count: number;
  active_count: number;
  channel_count: number;
}
const toGroupRow = (g: DbGroupCounts, adminsId: number): GroupListRow => ({
  id: g.id, name: g.name, createdAt: g.created_at, builtIn: g.id === adminsId, memberCount: g.member_count, activeCount: g.active_count, hasChannel: Number(g.channel_count) > 0,
});

export class PeopleStore {
  private readonly stmts = new Map<string, StatementSync>();
  constructor(readonly db: DatabaseSync) {}

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** Runs `fn` as one step. A savepoint opens a transaction when none is open and nests inside a `Storage.tx` when one is. */
  private atomic<T>(fn: () => T): T {
    this.db.exec('SAVEPOINT people');
    try {
      const out = fn();
      this.db.exec('RELEASE people');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK TO people');
      this.db.exec('RELEASE people');
      throw err;
    }
  }

  // ---- people ---------------------------------------------------------------------------------

  createPerson(rawName: string, groups: number | readonly number[] | null = null, now = Date.now(), by: ChangeBy = SERVER_CHANGE): { person: PersonRow; token: string; groups: { id: number; name: string }[] } {
    const name = cleanName(rawName, NAME_MAX, 'A name');
    // 'Admin' is the owner the server gives a report made with the admin secret; a person of that name would share it.
    if (name.toLowerCase() === ADMIN_OWNER.toLowerCase()) throw new PeopleError('invalid', `${ADMIN_OWNER} is reserved for the admin secret`);
    // The Admin log's Who column shows this actor for the secret; a person of that name would be indistinguishable from it.
    if (name.toLowerCase() === ADMIN_SECRET_ACTOR.toLowerCase()) throw new PeopleError('invalid', `${ADMIN_SECRET_ACTOR} is reserved for the admin secret`);
    checkTime(now, 'A creation time');
    const ids = groupIdList(groups);
    if (ids.length > MAX_GROUP_IDS) throw new PeopleError('invalid', `At most ${MAX_GROUP_IDS} groups at once`);
    return this.atomic(() => {
      if (this.findByName(name)) throw new PeopleError('duplicate', 'That name is already taken');
      const into = ids.map((id) => {
        const g = this.getGroup(id);
        if (!g) throw new PeopleError('not_found', 'That group does not exist');
        return { id: g.id, name: g.name };
      });
      const t = newPersonToken();
      const r = this.stmt('INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(name, name.toLowerCase(), t.keyId, t.hash, now);
      const person = this.getPerson(Number(r.lastInsertRowid))!;
      for (const g of into) this.join(person.id, g, now, by);
      return { person, token: t.token, groups: into };
    });
  }

  getPerson(id: number): PersonRow | undefined {
    const r = this.stmt('SELECT * FROM people WHERE id = ?').get(id) as DbPerson | undefined;
    return r && toPerson(r);
  }

  findByKeyId(keyId: string): PersonRow | undefined {
    const r = this.stmt('SELECT * FROM people WHERE key_id = ?').get(keyId) as DbPerson | undefined;
    return r && toPerson(r);
  }

  findByName(name: string): PersonRow | undefined {
    const r = this.stmt('SELECT * FROM people WHERE name_lower = ?').get(nameKey(name)) as
      | DbPerson
      | undefined;
    return r && toPerson(r);
  }

  /** New token for a person; the old one stops working and a revoked person is restored. Null if no such person. */
  rotate(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): { person: PersonRow; token: string } | null {
    const before = this.getPerson(id);
    if (!before) return null;
    return this.atomic(() => {
      const t = newPersonToken();
      this.stmt(
        'UPDATE people SET key_id = ?, token_hash = ?, rotated_at = ?, revoked_at = NULL WHERE id = ?',
      ).run(t.keyId, t.hash, now, id);
      // The person may be the second current member of a group, which then has its channel (#1486). A new token lifts a revocation, so it is a restore (#1488).
      ensureChannelsOf(this.db, id, now);
      if (before.revokedAt !== null) this.announceInGroups(id, 'restored', now, by);
      return { person: this.getPerson(id)!, token: t.token };
    });
  }

  /** Lifts a revocation without touching the token, as a certificate reissue does. True if the person was revoked. */
  restore(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): boolean {
    return this.atomic(() => {
      const restored = Number(this.stmt('UPDATE people SET revoked_at = NULL WHERE id = ? AND revoked_at IS NOT NULL').run(id).changes) > 0;
      if (restored) {
        ensureChannelsOf(this.db, id, now);
        this.announceInGroups(id, 'restored', now, by);
      }
      return restored;
    });
  }

  revoke(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): boolean {
    return this.atomic(() => {
      const revoked = Number(this.stmt('UPDATE people SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, id).changes) > 0;
      if (revoked) {
        this.settleAsks(now);
        this.announceInGroups(id, 'revoked', now, by);
      }
      return revoked;
    });
  }

  /** A line, and who is told of it, in every live group the person is in, even one with fewer than two members (#1488). A group that is archived is no one's, so it writes nothing. */
  private announceInGroups(personId: number, action: 'revoked' | 'restored', now: number, by: ChangeBy): void {
    const groups = this.stmt('SELECT g.id AS id, g.name AS name FROM person_groups pg JOIN groups g ON g.id = pg.group_id WHERE pg.person_id = ? AND g.archived_at IS NULL ORDER BY g.id').all(personId) as unknown as { id: number; name: string }[];
    for (const g of groups) this.announce(personId, g, action, now, by);
  }

  private isMember(personId: number, groupId: number): boolean {
    return this.stmt('SELECT 1 AS x FROM person_groups WHERE person_id = ? AND group_id = ?').get(personId, groupId) !== undefined;
  }

  private activeAdministrators(adminsId: number): number {
    return Number((this.stmt('SELECT COUNT(*) AS n FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = ? AND p.revoked_at IS NULL').get(adminsId) as { n: number }).n);
  }

  /**
   * Throws, changing nothing, when `id` is the only active member of Administrators: revoking their token or taking them out of the group
   * would leave nobody who can sign in to Admin with a name and a token (#583). A person outside the group, or already revoked, is fine.
   */
  assertNotLastAdministrator(id: number): void {
    const adminsId = this.administratorsGroupId();
    const p = this.getPerson(id);
    if (adminsId === null || !p || p.revokedAt !== null || !this.isMember(id, adminsId)) return;
    if (this.activeAdministrators(adminsId) <= 1) throw new PeopleError('invalid', lastAdministratorWords(p.name));
  }

  /**
   * Deletes these people in one step (#243); unknown ids are skipped. Their machines and memberships go with them. Sessions, spend and
   * Admin log entries keep the name as text. Refuses, deleting nobody, if it would leave Administrators empty.
   * Returns the people it removed.
   */
  deleteMany(ids: number[], now = Date.now(), by: ChangeBy = SERVER_CHANGE): PersonRow[] {
    checkTime(now, 'A deletion time');
    return this.atomic(() => {
      const found = [...new Set(ids)].map((id) => this.getPerson(id)).filter((p): p is PersonRow => p !== undefined);
      const adminsId = this.administratorsGroupId();
      // Only an active member can open Admin (isAdministrator), so only an active one counts as "the last".
      const goingAdmins = found.filter((p) => adminsId !== null && p.revokedAt === null && this.isMember(p.id, adminsId));
      if (adminsId !== null && goingAdmins.length > 0 && goingAdmins.length >= this.activeAdministrators(adminsId)) {
        throw new PeopleError('invalid', LAST_ADMINISTRATORS_DELETE_WORDS);
      }
      for (const p of found) {
        const groups = this.stmt('SELECT g.id AS id, g.name AS name FROM person_groups pg JOIN groups g ON g.id = pg.group_id WHERE pg.person_id = ? AND g.archived_at IS NULL ORDER BY g.name_lower, g.id').all(p.id) as unknown as { id: number; name: string }[];
        // A group that is archived is no one's, so its change writes no line, no notice and no acknowledgement (#1486); the person's own memberships go with them all the same.
        for (const g of groups) this.announce(p.id, g, 'removed', now, by, true);
        this.stmt('DELETE FROM people WHERE id = ?').run(p.id);
        // Their sessions and reporters keep the name as text but are no one's now (#1284): a new person who takes the name owns none of them.
        this.stmt('UPDATE sessions SET owner_id = NULL WHERE owner_id = ?').run(p.id);
        this.stmt('UPDATE reporters SET owner_id = NULL WHERE owner_id = ?').run(p.id);
        // Their daily rows keep the id, which no one holds now, and lose the group they were counted in, so their spend is in the fleet's figures and in no group's.
        for (const table of ['usage_daily', 'person_sessions_daily', 'person_places_daily']) this.stmt(`UPDATE ${table} SET group_name = '', group_id = 0 WHERE owner_id = ?`).run(p.id);
        this.forgetChat(p.name, p.id);
      }
      return found;
    });
  }

  /**
   * Everything Chat and the peer stores keep for a deleted person (#1051): their group channel, read counts, direct messages (the ones they own
   * and the ones with their `person:<id>` end), links and requests, and their owner defaults. The peer rows go by the person's id, never the name (#1284), and
   * a new person of the same name starts with none of it.
   * Sessions, spend and the Admin log keep the name as text, and so does General, a channel for everyone.
   */
  private forgetChat(name: string, personId: number): void {
    // The conversations of people and agents (#1278): they leave each one, and one left with no person goes with its messages.
    removePersonOf(this.db, personId);
    const pk = personKeyOf(personId);
    // The pins of the messages that go, and the person's own acknowledgements of pin notices (#1036).
    dropPinsOf(this.db, 'peer_messages', 'owner_id = ? OR from_session = ? OR to_session = ?', personId, pk, pk);
    dropPinsOf(this.db, 'group_messages', 'owner_id = ?', personId);
    this.db.prepare('DELETE FROM chat_pin_notice_acks WHERE person_id = ?').run(personId);
    for (const table of ['peer_messages', 'peer_rights', 'peer_requests', 'peer_owner_settings']) this.db.prepare(`DELETE FROM ${table} WHERE owner_id = ?`).run(personId);
    this.db.prepare('DELETE FROM peer_messages WHERE from_session = ? OR to_session = ?').run(pk, pk);
    this.db.prepare('DELETE FROM peer_rights WHERE from_key = ?').run(pk);
    this.db.prepare('DELETE FROM peer_requests WHERE from_key = ?').run(pk);
    // What Chat keeps for the person is found by their id (#1284), never by their name: a new person of the same name has a different id and starts with none of it.
    this.db.prepare('DELETE FROM group_messages WHERE owner_id = ?').run(personId);
    // The channels they opened stay, public like General, but no longer name them as the opener, so a new person of the same name cannot edit them (#1035).
    this.db.prepare('UPDATE public_channels SET created_by_id = NULL WHERE created_by_id = ?').run(personId);
    this.db.prepare('DELETE FROM chat_read_state WHERE person_id = ?').run(personId);
    // An Admin who is deleted no longer has to answer a request to delete a group channel (#1496).
    this.db.prepare('DELETE FROM channel_delete_answers WHERE person_id = ?').run(personId);
    // What they were told of a group's changes is theirs alone, so none of it is kept and none can be acknowledged (#1488).
    forgetNotices(this.db, personId);
    // The agents they joined to a group channel go; their messages in it stay, with the author id kept (DECISIONS 77), and nobody matches that id now (#1486).
    this.db.prepare('DELETE FROM gchannel_agents WHERE owner_id = ?').run(personId);
    // Their own flags (a paused or disconnected group or channel) go too, so a new person of the same name does not start paused.
    // order-insensitive: each flag is deleted on its own key.
    for (const s of this.db.prepare("SELECT key FROM settings WHERE substr(key, 1, 10) = 'chat.flag.' ORDER BY key").all() as unknown as { key: string }[]) {
      if (isFlagOfPerson(s.key.slice(FLAG_PREFIX.length), personId)) this.db.prepare('DELETE FROM settings WHERE key = ?').run(s.key);
    }
    // The Admin records owed only to this person can never be seen, so they go; one owed to others too stays for them (#1051). One that names nobody is not theirs.
    // The records still owed to this person are found by the person (#1061); one they have already seen is not owed and stays by retention.
    const owed = this.db
      .prepare('SELECT r.thread, r.admin_key, r.started_at, r.people FROM chat_admin_owed o JOIN chat_admin_reads r ON r.thread = o.thread AND r.admin_key = o.admin_key AND r.started_at = o.started_at WHERE o.person_id = ? ORDER BY r.thread, r.started_at, r.admin_key')
      .all(personId) as unknown as { thread: string; admin_key: string; started_at: number; people: string }[];
    this.db.prepare('DELETE FROM chat_admin_owed WHERE person_id = ?').run(personId);
    for (const r of owed) {
      const out = withoutPerson(r, personId);
      if (out === 'none') continue;
      if (out === 'drop') this.db.prepare('DELETE FROM chat_admin_reads WHERE thread = ? AND admin_key = ? AND started_at = ?').run(r.thread, r.admin_key, r.started_at);
      else this.db.prepare('UPDATE chat_admin_reads SET people = ? WHERE thread = ? AND admin_key = ? AND started_at = ?').run(out.people, r.thread, r.admin_key, r.started_at);
    }
  }

  /**
   * Records a report from a person: the time and the machine it came from. A machine that sent an id is listed once as
   * `name (first four of id)`; one that did not is listed by its source address. The list is bounded (#379): machines
   * unseen for MACHINE_MAX_AGE_MS go, and so does everything past the MACHINES_KEPT most recent.
   */
  touch(personId: number, address: string | null, now: number, machine?: { name: string; id: string } | null): void {
    this.stmt('UPDATE people SET last_report_at = ? WHERE id = ?').run(now, personId);
    const label = machine ? `${machine.name} (${machine.id.slice(0, 4)})` : address;
    if (!label) return;
    this.stmt(
      `INSERT INTO person_machines (person_id, machine, last_seen_at) VALUES (?, ?, ?)
       ON CONFLICT(person_id, machine) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
    ).run(personId, label.slice(0, 120), now);
    this.stmt('DELETE FROM person_machines WHERE person_id = ? AND last_seen_at < ?').run(personId, now - MACHINE_MAX_AGE_MS);
    this.stmt(
      `DELETE FROM person_machines WHERE person_id = ? AND machine NOT IN
         (SELECT machine FROM person_machines WHERE person_id = ? ORDER BY last_seen_at DESC, machine LIMIT ?)`,
    ).run(personId, personId, MACHINES_KEPT);
  }

  // ---- memberships (#1390) --------------------------------------------------------------------

  /** One row of `group_changes`: a membership added or removed, or (with no person) the archive or unarchive of the group, which the group's channel shows as a permanent line. */
  private recordChange(personId: number, g: { id: number; name: string }, action: NoticeAction | 'renamed', now: number, by: ChangeBy): number {
    return Number(this.stmt('INSERT INTO group_changes (t, person_id, group_id, group_name, action, by_id, by_name) VALUES (?, ?, ?, ?, ?, ?, ?)').run(now, personId, g.id, g.name, action, by.id, by.name.slice(0, 80)).lastInsertRowid);
  }

  /** One line, and in the same step who is told of it (#1488): the current members of the group's channel (not the one who acted), and the person removed or revoked. */
  private announce(personId: number, g: { id: number; name: string }, action: NoticeAction, now: number, by: ChangeBy, gone = false): void {
    const changeId = this.recordChange(personId, g, action, now, by);
    recordTold(this.db, { changeId, groupId: g.id, action, subject: personId === NO_PERSON ? null : personId, by: by.id, gone });
  }

  /** Ends the open asks to maintain a project that this change of membership settles (#1404), in the step that made it: those of people who are no longer members, and of members who became Admins. */
  private settleAsks(now: number): void {
    for (const sql of SETTLE_ASKS) this.stmt(sql).run(now);
  }

  private join(personId: number, g: { id: number; name: string }, now: number, by: ChangeBy): void {
    this.stmt('INSERT INTO person_groups (person_id, group_id, added_at) VALUES (?, ?, ?)').run(personId, g.id, now);
    this.settleAsks(now);
    const changeId = this.recordChange(personId, g, 'added', now, by);
    // A group that now has two members has a channel, and keeps it however few it has after (#1486); it is told once it has one.
    ensureChannel(this.db, g.id, g.name, now);
    recordTold(this.db, { changeId, groupId: g.id, action: 'added', subject: personId, by: by.id });
  }

  /** The person and group of one change, after the checks both directions share. Null when either does not exist. */
  private change(personId: number, groupId: number, now: number): { person: PersonRow; group: { id: number; name: string }; member: boolean } | null {
    checkTime(now, 'A change time');
    const person = this.getPerson(personId);
    const group = this.getGroup(groupId);
    if (!person || !group) return null;
    if (person.revokedAt !== null) throw new PeopleError('invalid', REVOKED_GROUPS_WORDS);
    return { person, group, member: this.isMember(personId, groupId) };
  }

  addToGroup(personId: number, groupId: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): MembershipResult | null {
    return this.atomic(() => {
      const c = this.change(personId, groupId, now);
      if (!c) return null;
      if (!c.member) this.join(personId, c.group, now, by);
      return { personName: c.person.name, groupName: c.group.name, changed: !c.member };
    });
  }

  removeFromGroup(personId: number, groupId: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): MembershipResult | null {
    return this.atomic(() => {
      const c = this.change(personId, groupId, now);
      if (!c) return null;
      if (c.member) {
        if (groupId === this.administratorsGroupId()) this.assertNotLastAdministrator(personId);
        this.stmt('DELETE FROM person_groups WHERE person_id = ? AND group_id = ?').run(personId, groupId);
        this.settleAsks(now);
        this.announce(personId, c.group, 'removed', now, by);
      }
      return { personName: c.person.name, groupName: c.group.name, changed: c.member };
    });
  }

  membershipChanges(opts: Partial<PageIn>): Paged<MembershipChangeRow> {
    const { page, pageSize } = clampPage(opts);
    const total = (this.stmt("SELECT COUNT(*) AS n FROM group_changes WHERE action IN ('added', 'removed')").get() as { n: number }).n;
    const rows = this.stmt("SELECT id, t, person_id AS personId, group_id AS groupId, group_name AS groupName, action, by_id AS byId, by_name AS byName FROM group_changes WHERE action IN ('added', 'removed') ORDER BY id DESC LIMIT ? OFFSET ?")
      .all(pageSize, (page - 1) * pageSize) as unknown as MembershipChangeRow[];
    return { total, page, pageSize, rows: rows.map((r) => ({ ...r })) };
  }

  groupNoticesOwed(personId: number): GroupNotice[] {
    return noticesOwed(this.db, personId);
  }

  acknowledgeGroupNotice(changeId: number, personId: number, now = Date.now()): boolean {
    checkTime(now, 'An acknowledgement time');
    return acknowledgeNotice(this.db, changeId, personId, now);
  }

  // ---- lists ----------------------------------------------------------------------------------

  list(opts: ListIn<(typeof PEOPLE_SORTS)[number]>): Paged<PersonListRow> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    // EXISTS and never a join, so a person in several matching groups is one row and counted once.
    const where = q
      ? `WHERE p.name_lower LIKE :like ESCAPE '\\'
           OR EXISTS (SELECT 1 FROM person_groups s JOIN groups g ON g.id = s.group_id WHERE s.person_id = p.id AND ${LIVE} AND g.name_lower LIKE :like ESCAPE '\\')
           OR EXISTS (SELECT 1 FROM person_machines m WHERE m.person_id = p.id AND lower(m.machine) LIKE :like ESCAPE '\\')`
      : '';
    const params: Record<string, string | number> = q ? { like: likeTerm(q) } : {};
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM people p ${where}`).get(params) as { n: number }).n;
    const by = PEOPLE_BY[sortOf(PEOPLE_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = this.db.prepare(
      `SELECT p.*, ${MEMBERSHIP}, (SELECT COUNT(*) FROM person_machines m WHERE m.person_id = p.id) AS machine_count, ${by} AS sort_key
       FROM people p ${where} ORDER BY sort_key ${dir}, p.name_lower, p.id LIMIT :limit OFFSET :offset`,
    ).all({ ...params, admins: this.administratorsGroupId() ?? 0, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as (DbPerson & DbMembership & { machine_count: number })[];
    return {
      total,
      page,
      pageSize,
      rows: rows.map((r) => {
        const { tokenHash: _h, keyId, ...rest } = toPerson(r);
        void _h;
        return { ...rest, ...toMembership(r), credential: `pdm_${keyId}`, machineCount: r.machine_count };
      }),
    };
  }

  membershipOf(personId: number): PersonMembership | undefined {
    const r = this.db.prepare(`SELECT p.id AS id, p.name AS name, p.revoked_at AS revoked_at, ${MEMBERSHIP} FROM people p WHERE p.id = :id`)
      .get({ id: personId, admins: this.administratorsGroupId() ?? 0 }) as unknown as (DbMembership & { id: number; name: string; revoked_at: number | null }) | undefined;
    return r && { id: r.id, name: r.name, revokedAt: r.revoked_at, ...toMembership(r) };
  }

  groupsOfPerson(personId: number, opts: ListIn<(typeof GROUP_SORTS)[number]>): Paged<PersonGroupRow> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `WHERE pg.person_id = :person AND ${LIVE}${q ? " AND g.name_lower LIKE :like ESCAPE '\\'" : ''}`;
    const params: Record<string, string | number> = { person: personId, ...(q ? { like: likeTerm(q) } : {}) };
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM person_groups pg JOIN groups g ON g.id = pg.group_id ${where}`).get(params) as { n: number }).n;
    const by = GROUP_BY[sortOf(GROUP_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const adminsId = this.administratorsGroupId();
    const rows = this.db.prepare(
      `SELECT g.id AS id, g.name AS name, pg.added_at AS added_at, (SELECT COUNT(*) FROM person_groups c WHERE c.group_id = g.id) AS member_count, ${by} AS sort_key
       FROM person_groups pg JOIN groups g ON g.id = pg.group_id ${where} ORDER BY sort_key ${dir}, g.name_lower, g.id LIMIT :limit OFFSET :offset`,
    ).all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as { id: number; name: string; added_at: number; member_count: number }[];
    return { total, page, pageSize, rows: rows.map((g) => ({ id: g.id, name: g.name, builtIn: g.id === adminsId, memberCount: g.member_count, addedAt: g.added_at })) };
  }

  machinesOfPerson(personId: number, opts: ListIn<(typeof MACHINE_SORTS)[number]>): Paged<MachineRow> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `WHERE person_id = :person${q ? " AND lower(machine) LIKE :like ESCAPE '\\'" : ''}`;
    const params: Record<string, string | number> = { person: personId, ...(q ? { like: likeTerm(q) } : {}) };
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM person_machines ${where}`).get(params) as { n: number }).n;
    const by = MACHINE_BY[sortOf(MACHINE_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = this.db.prepare(`SELECT machine, last_seen_at FROM person_machines ${where} ORDER BY ${by} ${dir}, lower(machine), machine LIMIT :limit OFFSET :offset`)
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as { machine: string; last_seen_at: number }[];
    return { total, page, pageSize, rows: rows.map((m) => ({ name: m.machine, lastSeenAt: m.last_seen_at })) };
  }

  membersOfGroup(groupId: number, opts: ListIn<(typeof MEMBER_SORTS)[number]>): Paged<PersonMembership> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `WHERE pg.group_id = :group AND EXISTS (SELECT 1 FROM groups g WHERE g.id = pg.group_id AND ${LIVE})${q ? " AND p.name_lower LIKE :like ESCAPE '\\'" : ''}`;
    const params: Record<string, string | number> = { group: groupId, ...(q ? { like: likeTerm(q) } : {}) };
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM person_groups pg JOIN people p ON p.id = pg.person_id ${where}`).get(params) as { n: number }).n;
    const by = MEMBER_BY[sortOf(MEMBER_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = this.db.prepare(
      `SELECT p.id AS id, p.name AS name, p.revoked_at AS revoked_at, ${MEMBERSHIP}, ${by} AS sort_key
       FROM person_groups pg JOIN people p ON p.id = pg.person_id ${where} ORDER BY sort_key ${dir}, p.name_lower, p.id LIMIT :limit OFFSET :offset`,
    ).all({ ...params, admins: this.administratorsGroupId() ?? 0, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as (DbMembership & { id: number; name: string; revoked_at: number | null })[];
    return { total, page, pageSize, rows: rows.map((r) => ({ id: r.id, name: r.name, revokedAt: r.revoked_at, ...toMembership(r) })) };
  }

  pickGroups(opts: { q?: string; personId?: number; have?: readonly number[]; limit?: number }): Picks<GroupPick> {
    const q = searchOf(opts.q);
    const have = groupIdList(opts.have ?? []).slice(0, MAX_GROUP_IDS);
    const like = { like: likeTerm(q) };
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM groups g WHERE ${LIVE} AND g.name_lower LIKE :like ESCAPE '\\'`).get(like) as { n: number }).n;
    const chosen = have.length ? `g.id IN (${have.map((_, i) => `:have${i}`).join(',')}) OR ` : '';
    const rows = this.db.prepare(
      `SELECT g.id AS id, g.name AS name, (SELECT COUNT(*) FROM person_groups c WHERE c.group_id = g.id) AS member_count,
         CASE WHEN ${chosen}EXISTS (SELECT 1 FROM person_groups h WHERE h.group_id = g.id AND h.person_id = :person) THEN 1 ELSE 0 END AS had,
         CASE WHEN g.name_lower LIKE :starts ESCAPE '\\' THEN 0 ELSE 1 END AS later
       FROM groups g WHERE ${LIVE} AND g.name_lower LIKE :like ESCAPE '\\' ORDER BY had, later, g.name_lower, g.id LIMIT :limit`,
    ).all({ ...like, ...Object.fromEntries(have.map((id, i) => [`have${i}`, id])), person: opts.personId ?? 0, starts: `${escapeLike(q)}%`, limit: pickLimit(opts.limit) }) as unknown as { id: number; name: string; member_count: number; had: number }[];
    const adminsId = this.administratorsGroupId();
    return { total, rows: rows.map((g) => ({ id: g.id, name: g.name, builtIn: g.id === adminsId, memberCount: g.member_count, has: g.had === 1 })) };
  }

  pickPeople(opts: { q?: string; groupId: number; limit?: number }): Picks<PersonPick> {
    const q = searchOf(opts.q);
    const like = { like: likeTerm(q) };
    const total = (this.db.prepare("SELECT COUNT(*) AS n FROM people p WHERE p.name_lower LIKE :like ESCAPE '\\'").get(like) as { n: number }).n;
    const inIt = 'EXISTS (SELECT 1 FROM person_groups h WHERE h.person_id = p.id AND h.group_id = :group)';
    const rows = this.db.prepare(
      `SELECT p.id AS id, p.name AS name, p.revoked_at AS revoked_at, (SELECT COUNT(*) FROM person_groups c JOIN groups cg ON cg.id = c.group_id WHERE c.person_id = p.id AND cg.archived_at IS NULL) AS group_count,
         CASE WHEN ${inIt} THEN 1 ELSE 0 END AS had,
         CASE WHEN p.revoked_at IS NOT NULL OR ${inIt} THEN 1 ELSE 0 END AS unusable,
         CASE WHEN p.name_lower LIKE :starts ESCAPE '\\' THEN 0 ELSE 1 END AS later
       FROM people p WHERE p.name_lower LIKE :like ESCAPE '\\' ORDER BY unusable, later, p.name_lower, p.id LIMIT :limit`,
    ).all({ ...like, group: opts.groupId, starts: `${escapeLike(q)}%`, limit: pickLimit(opts.limit) }) as unknown as { id: number; name: string; revoked_at: number | null; group_count: number; had: number }[];
    return { total, rows: rows.map((p) => ({ id: p.id, name: p.name, groupCount: p.group_count, revoked: p.revoked_at !== null, has: p.had === 1 })) };
  }

  // ---- groups ---------------------------------------------------------------------------------

  createGroup(rawName: string, now = Date.now()): { id: number; name: string } {
    const name = groupNameOf(rawName);
    checkTime(now, 'A group time');
    this.assertNameFree(name, null);
    const r = this.stmt('INSERT INTO groups (name, name_lower, created_at) VALUES (?, ?, ?)').run(name, name, now);
    return { id: Number(r.lastInsertRowid), name };
  }

  /** Throws `duplicate` when another group (not `except`) or a public channel has this folded name: the two share one list (#1504). */
  private assertNameFree(name: string, except: number | null): void {
    const other = this.stmt('SELECT id FROM groups WHERE name_lower = ?').get(name) as { id: number } | undefined;
    if (other && other.id !== except) throw new PeopleError('duplicate', 'That group already exists');
    if (this.stmt('SELECT 1 AS x FROM public_channels WHERE name = ?').get(name)) throw new PeopleError('duplicate', `There is already a channel named ${name}.`);
  }

  renameGroup(id: number, rawName: string, now = Date.now(), by: ChangeBy = SERVER_CHANGE): { id: number; name: string } {
    const name = groupNameOf(rawName);
    checkTime(now, 'A group time');
    return this.atomic(() => {
      const row = this.stmt('SELECT name, archived_at FROM groups WHERE id = ?').get(id) as { name: string; archived_at: number | null } | undefined;
      if (!row) throw new PeopleError('not_found', 'That group does not exist');
      // An archived group keeps `<name>-<archiveEpoch>` until it is unarchived (#1486), so it is refused with a reason of its own (#1487).
      if (row.archived_at !== null) throw new PeopleError('archived', 'That group is archived (deleted) and cannot be renamed. Unarchive it first.');
      if (id === this.administratorsGroupId()) throw new PeopleError('invalid', `${ADMINISTRATORS_GROUP} is built in and cannot be renamed`);
      this.assertNameFree(name, id);
      this.stmt('UPDATE groups SET name = ?, name_lower = ? WHERE id = ?').run(name, name, id);
      // Its channel is named after it, under the same id (#1486).
      this.stmt('UPDATE gchannels SET name = ? WHERE id = ?').run(name, id);
      // One permanent line in the channel, from `group_changes` and written in this step. The name it already has changes nothing, so it writes none.
      if (row.name !== name) this.recordChange(NO_PERSON, { id, name: renameNames(row.name, name) }, 'renamed', now, by);
      return { id, name };
    });
  }

  groupRenames(): GroupRenameRow[] {
    const rows = this.stmt('SELECT seq, t, group_id, old_name, new_name FROM group_renames ORDER BY seq').all() as unknown as { seq: number; t: number; group_id: number; old_name: string; new_name: string }[];
    return rows.map((r) => ({ seq: r.seq, t: r.t, groupId: r.group_id, from: r.old_name, to: r.new_name }));
  }

  getGroup(id: number): { id: number; name: string } | undefined {
    return this.stmt('SELECT id, name FROM groups WHERE id = ? AND archived_at IS NULL').get(id) as { id: number; name: string } | undefined;
  }

  groupSummary(id: number): GroupSummary | undefined {
    const g = this.db.prepare(
      `SELECT ${GROUP_COUNTS},
         (SELECT COUNT(*) FROM person_groups s WHERE s.group_id = g.id AND NOT EXISTS (SELECT 1 FROM person_groups o JOIN groups og ON og.id = o.group_id WHERE o.person_id = s.person_id AND o.group_id <> s.group_id AND og.archived_at IS NULL)) AS only_count
       FROM groups g WHERE g.id = ? AND ${LIVE}`,
    ).get(id) as unknown as (DbGroupCounts & { only_count: number }) | undefined;
    return g && { ...toGroupRow(g, this.administratorsGroupId() ?? 0), onlyGroupCount: g.only_count };
  }

  /** Archives a group and its channel, which share one id, in one step (#1486). See `PeopleStoreApi.deleteGroup`. Returns who was in it, by name. */
  deleteGroup(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): { id: number; name: string }[] | null {
    if (id === this.administratorsGroupId()) throw new PeopleError('invalid', `${ADMINISTRATORS_GROUP} is built in and cannot be deleted`);
    checkTime(now, 'A deletion time');
    return this.atomic(() => {
      const group = this.getGroup(id);
      if (!group) return null;
      const members = this.stmt('SELECT p.id AS id, p.name AS name FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = ? ORDER BY p.name_lower, p.id').all(id) as unknown as { id: number; name: string }[];
      const archivedName = `${group.name}-${now}`;
      this.stmt('UPDATE groups SET name = ?, name_lower = ?, archived_at = ? WHERE id = ?').run(archivedName, archivedName, now, id);
      this.settleAsks(now);
      // A group of fewer than two members has no channel and is archived all the same, so its id stays for its spend history; it is unarchived and listed like any other, and its maintainers and the Admins are told (#1433).
      this.stmt('UPDATE gchannels SET archived_at = ?, archived_by_id = ?, archived_by_name = ? WHERE id = ? AND archived_at IS NULL').run(now, by.id, by.name.slice(0, 80), id);
      this.announce(NO_PERSON, group, 'archived', now, by);
      return members.map((p) => ({ id: p.id, name: p.name }));
    });
  }

  unarchiveGroup(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): { id: number; name: string } | null {
    checkTime(now, 'An unarchive time');
    return this.atomic(() => {
      // Any archived group, a group with no channel (fewer than two people) included (#1433): the name to restore is its channel's, or the one the archive put a time after.
      const g = this.stmt(`SELECT g.name AS name, g.archived_at AS archived_at, c.name AS channel, c.id AS channel_id FROM ${ARCHIVED_FROM} WHERE g.id = ? AND ${ARCHIVED_WHERE}`).get(id) as { name: string; archived_at: number; channel: string | null; channel_id: number | null } | undefined;
      if (!g) return null;
      const name = g.channel ?? nameBeforeArchive(g.name, Number(g.archived_at));
      // An open request to delete the group for good blocks it (#1496); an ended one goes.
      clearForUnarchive(this.db, this.stmt('SELECT id, name, archived_at, deleted_at FROM groups WHERE id = ?').get(id) as unknown as Parameters<typeof clearForUnarchive>[1], now);
      this.assertNameFree(name, id);
      this.stmt('UPDATE groups SET name = ?, name_lower = ?, archived_at = NULL WHERE id = ?').run(name, name, id);
      // A group with no channel has no channel to change, and its maintainers and the Admins are told all the same (#1433).
      if (g.channel_id !== null) {
        this.stmt('UPDATE gchannels SET archived_at = NULL, archived_by_id = NULL, archived_by_name = NULL, unarchived_at = ?, unarchived_by_id = ?, unarchived_by_name = ? WHERE id = ?').run(now, by.id, by.name.slice(0, 80), id);
      }
      this.announce(NO_PERSON, { id, name }, 'unarchived', now, by);
      return { id, name };
    });
  }

  listArchivedChannels(opts: ListIn<(typeof ARCHIVED_CHANNEL_SORTS)[number]>): Paged<ArchivedChannelRow> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `${ARCHIVED_WHERE}${q ? " AND (g.name_lower LIKE :like ESCAPE '\\' OR c.name LIKE :like ESCAPE '\\')" : ''}`;
    const params: Record<string, string | number> = q ? { like: likeTerm(q) } : {};
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM ${ARCHIVED_FROM} WHERE ${where}`).get(params) as { n: number }).n;
    const by = ARCHIVED_BY[sortOf(ARCHIVED_CHANNEL_SORTS, opts.sort)];
    const rows = this.db.prepare(`SELECT ${ARCHIVED_COLS}, ${by} AS sort_key FROM ${ARCHIVED_FROM} WHERE ${where} ORDER BY sort_key ${direction(opts.dir)}, g.name_lower, g.id LIMIT :limit OFFSET :offset`)
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as unknown as DbArchivedChannel[];
    const requests = requestsOf(this.db, rows.map((r) => Number(r.id)));
    return { total, page, pageSize, rows: rows.map((r) => toArchivedChannel(r, requests.get(Number(r.id)) ?? null)) };
  }

  /** Asks for an archived group to be deleted for good (#1496). See `PeopleStoreApi.requestChannelDelete`. */
  requestChannelDelete(groupId: number, personId: number, now = Date.now()): ChannelDeleteResult {
    return this.atomic(() => requestChannelDelete(this.db, groupId, personId, now));
  }

  answerChannelDelete(groupId: number, personId: number, answer: 'approve' | 'refuse', now = Date.now()): ChannelDeleteResult {
    return this.atomic(() => answerChannelDelete(this.db, groupId, personId, answer, now));
  }

  cancelChannelDelete(groupId: number, personId: number): { name: string } {
    return this.atomic(() => cancelChannelDelete(this.db, groupId, personId));
  }

  expireChannelDeletes(now = Date.now()): { id: number; name: string }[] {
    return this.atomic(() => expireChannelDeletes(this.db, now));
  }

  getChannelDelete(groupId: number): ChannelDeleteRequest | null {
    return getChannelDelete(this.db, groupId);
  }

  listGroups(opts: ListIn<(typeof GROUP_SORTS)[number]>): Paged<GroupListRow> {
    const { page, pageSize } = clampPage(opts);
    const total = (this.stmt('SELECT COUNT(*) AS n FROM groups WHERE archived_at IS NULL').get() as { n: number }).n;
    const by = GROUP_BY[sortOf(GROUP_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = this.db.prepare(`SELECT ${GROUP_COUNTS}, ${by} AS sort_key FROM groups g WHERE ${LIVE} ORDER BY sort_key ${dir}, g.name_lower, g.id LIMIT ? OFFSET ?`)
      .all(pageSize, (page - 1) * pageSize) as unknown as DbGroupCounts[];
    const adminsId = this.administratorsGroupId() ?? 0;
    return { total, page, pageSize, rows: rows.map((g) => toGroupRow(g, adminsId)) };
  }

  /** Every group, for the report filters. */
  allGroups(): { id: number; name: string; builtIn: boolean }[] {
    const adminsId = this.administratorsGroupId();
    const rows = this.stmt('SELECT id, name FROM groups WHERE archived_at IS NULL ORDER BY name_lower').all() as unknown as { id: number; name: string }[];
    return rows.map((g) => ({ ...g, builtIn: g.id === adminsId }));
  }

  // ---- administrators (issue #172) -------------------------------------------------------------

  administratorsGroupId(): number | null {
    const r = this.stmt('SELECT id FROM groups WHERE built_in = 1').get() as { id: number } | undefined;
    return r?.id ?? null;
  }

  /** True when the person exists, their token is not revoked and one of their groups is Administrators. */
  isAdministrator(personId: number): boolean {
    const p = this.getPerson(personId);
    const adminsId = this.administratorsGroupId();
    return !!p && p.revokedAt === null && adminsId !== null && this.isMember(personId, adminsId);
  }

  /** The administrator a presented token belongs to, or undefined (unknown, revoked, wrong token or not in Administrators). */
  findAdministratorByToken(token: string): PersonRow | undefined {
    const parsed = parsePersonToken(token);
    if (!parsed) return undefined;
    const p = this.findByKeyId(parsed.keyId);
    if (!p || !tokenMatches(token, p.tokenHash)) return undefined;
    return this.isAdministrator(p.id) ? p : undefined;
  }

  // ---- settings and log -----------------------------------------------------------------------

  /** Never pass a token or the admin secret in `detail`. */
  log(kind: string, detail: string, source: string, now = Date.now(), actor: string | null = null): void {
    checkTime(now, 'A log time');
    this.stmt('INSERT INTO admin_log (t, kind, detail, source, actor) VALUES (?, ?, ?, ?, ?)').run(
      now,
      kind.slice(0, 40),
      detail.slice(0, 300),
      source.slice(0, 80),
      actor === null ? null : actor.slice(0, 80),
    );
  }

  listLog(opts: Partial<PageIn>): Paged<LogRow> {
    const { page, pageSize } = clampPage(opts);
    const total = (this.stmt('SELECT COUNT(*) AS n FROM admin_log').get() as { n: number }).n;
    const rows = this.stmt('SELECT id, t, kind, detail, source, actor FROM admin_log ORDER BY id DESC LIMIT ? OFFSET ?').all(
      pageSize,
      (page - 1) * pageSize,
    ) as unknown as LogRow[];
    return { total, page, pageSize, rows };
  }
}
