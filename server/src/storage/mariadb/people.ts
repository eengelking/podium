// People, their tokens, groups and the admin log on MariaDB (#823): the SQLite store's logic over `MariaDbConn`, as on PostgreSQL. A method that reads and
// then writes is one transaction, which is what the SQLite lock gave it.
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
import type { PeopleStoreApi } from '../types.js';
import { asciiLower, LIKE_ESCAPE, type MariaDbConn, type Param } from './conn.js';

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
const MACHINE_BY: Record<(typeof MACHINE_SORTS)[number], string> = { name: asciiLower('machine'), seen: 'last_seen_at' };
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

class MariaPeopleStore implements PeopleStoreApi {
  constructor(private readonly db: MariaDbConn) {}

  // ---- people ---------------------------------------------------------------------------------

  async createPerson(rawName: string, groups: number | readonly number[] | null = null, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<{ person: PersonRow; token: string; groups: { id: number; name: string }[] }> {
    const name = cleanName(rawName, NAME_MAX, 'A name');
    // 'Admin' is the owner the server gives a report made with the admin secret; a person of that name would share it.
    if (name.toLowerCase() === ADMIN_OWNER.toLowerCase()) throw new PeopleError('invalid', `${ADMIN_OWNER} is reserved for the admin secret`);
    // The Admin log's Who column shows this actor for the secret; a person of that name would be indistinguishable from it.
    if (name.toLowerCase() === ADMIN_SECRET_ACTOR.toLowerCase()) throw new PeopleError('invalid', `${ADMIN_SECRET_ACTOR} is reserved for the admin secret`);
    checkTime(now, 'A creation time');
    const ids = groupIdList(groups);
    if (ids.length > MAX_GROUP_IDS) throw new PeopleError('invalid', `At most ${MAX_GROUP_IDS} groups at once`);
    return await this.db.tx(async () => {
      if (await this.findByName(name)) throw new PeopleError('duplicate', 'That name is already taken');
      const into: { id: number; name: string }[] = [];
      for (const id of ids) {
        const g = await this.getGroup(id);
        if (!g) throw new PeopleError('not_found', 'That group does not exist');
        into.push({ id: g.id, name: g.name });
      }
      const t = newPersonToken();
      const r = await this.db.get<{ id: number }>(
        'INSERT INTO people (name, name_lower, key_id, token_hash, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
        [name, name.toLowerCase(), t.keyId, t.hash, now],
      );
      const person = (await this.getPerson(r!.id))!;
      for (const g of into) await this.join(person.id, g, now, by);
      return { person, token: t.token, groups: into };
    });
  }

  async getPerson(id: number): Promise<PersonRow | undefined> {
    const r = await this.db.get<DbPerson>('SELECT * FROM people WHERE id = ?', [id]);
    return r && toPerson(r);
  }

  async findByKeyId(keyId: string): Promise<PersonRow | undefined> {
    const r = await this.db.get<DbPerson>('SELECT * FROM people WHERE key_id = ?', [keyId]);
    return r && toPerson(r);
  }

  async findByName(name: string): Promise<PersonRow | undefined> {
    const r = await this.db.get<DbPerson>('SELECT * FROM people WHERE name_lower = ?', [nameKey(name)]);
    return r && toPerson(r);
  }

  /** New token for a person; the old one stops working and a revoked person is restored. Null if no such person. */
  rotate(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<{ person: PersonRow; token: string } | null> {
    return this.db.tx(async () => {
      const before = await this.getPerson(id);
      if (!before) return null;
      const t = newPersonToken();
      await this.db.run('UPDATE people SET key_id = ?, token_hash = ?, rotated_at = ?, revoked_at = NULL WHERE id = ?', [t.keyId, t.hash, now, id]);
      // The person may be the second current member of a group, which then has its channel (#1486). A new token lifts a revocation, so it is a restore (#1488).
      await ensureChannelsOf(this.db, id, now);
      if (before.revokedAt !== null) await this.announceInGroups(id, 'restored', now, by);
      return { person: (await this.getPerson(id))!, token: t.token };
    });
  }

  restore(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<boolean> {
    return this.db.tx(async () => {
      const restored = (await this.db.run('UPDATE people SET revoked_at = NULL WHERE id = ? AND revoked_at IS NOT NULL', [id])) > 0;
      if (restored) {
        await ensureChannelsOf(this.db, id, now);
        await this.announceInGroups(id, 'restored', now, by);
      }
      return restored;
    });
  }

  revoke(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<boolean> {
    return this.db.tx(async () => {
      const revoked = (await this.db.run('UPDATE people SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [now, id])) > 0;
      if (revoked) {
        await this.settleAsks(now);
        await this.announceInGroups(id, 'revoked', now, by);
      }
      return revoked;
    });
  }

  /** A line, and who is told of it, in every live group the person is in, even one with fewer than two members (#1488). A group that is archived is no one's, so it writes nothing. */
  private async announceInGroups(personId: number, action: 'revoked' | 'restored', now: number, by: ChangeBy): Promise<void> {
    const groups = await this.db.all<{ id: number; name: string }>('SELECT g.id AS id, g.name AS name FROM person_groups pg JOIN "groups" g ON g.id = pg.group_id WHERE pg.person_id = ? AND g.archived_at IS NULL ORDER BY g.id', [personId]);
    for (const g of groups) await this.announce(personId, g, action, now, by);
  }

  private async isMember(personId: number, groupId: number): Promise<boolean> {
    return (await this.db.get('SELECT 1 AS x FROM person_groups WHERE person_id = ? AND group_id = ?', [personId, groupId])) !== undefined;
  }

  private async activeAdministrators(adminsId: number): Promise<number> {
    return Number((await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = ? AND p.revoked_at IS NULL', [adminsId]))!.n);
  }

  async assertNotLastAdministrator(id: number): Promise<void> {
    const adminsId = await this.administratorsGroupId();
    const p = await this.getPerson(id);
    if (adminsId === null || !p || p.revokedAt !== null || !(await this.isMember(id, adminsId))) return;
    if ((await this.activeAdministrators(adminsId)) <= 1) throw new PeopleError('invalid', lastAdministratorWords(p.name));
  }

  async deleteMany(ids: number[], now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<PersonRow[]> {
    checkTime(now, 'A deletion time');
    return await this.db.tx(async () => {
      const found: PersonRow[] = [];
      for (const id of new Set(ids)) {
        const p = await this.getPerson(id);
        if (p) found.push(p);
      }
      const adminsId = await this.administratorsGroupId();
      // Only an active member can open Admin (isAdministrator), so only an active one counts as "the last".
      let goingAdmins = 0;
      for (const p of found) if (adminsId !== null && p.revokedAt === null && (await this.isMember(p.id, adminsId))) goingAdmins++;
      if (adminsId !== null && goingAdmins > 0 && goingAdmins >= (await this.activeAdministrators(adminsId))) {
        throw new PeopleError('invalid', LAST_ADMINISTRATORS_DELETE_WORDS);
      }
      for (const p of found) {
        const groups = await this.db.all<{ id: number; name: string }>('SELECT g.id AS id, g.name AS name FROM person_groups pg JOIN groups g ON g.id = pg.group_id WHERE pg.person_id = ? AND g.archived_at IS NULL ORDER BY g.name_lower, g.id', [p.id]);
        // A group that is archived is no one's, so its change writes no line, no notice and no acknowledgement (#1486); the person's own memberships go with them all the same.
        for (const g of groups) await this.announce(p.id, g, 'removed', now, by, true);
        await this.db.run('DELETE FROM people WHERE id = ?', [p.id]);
        // Their sessions and reporters keep the name as text but are no one's now (#1284): a new person who takes the name owns none of them.
        await this.db.run('UPDATE sessions SET owner_id = NULL WHERE owner_id = ?', [p.id]);
        await this.db.run('UPDATE reporters SET owner_id = NULL WHERE owner_id = ?', [p.id]);
        // Their daily rows keep the id, which no one holds now, and lose the group they were counted in, so their spend is in the fleet's figures and in no group's.
        for (const table of ['usage_daily', 'person_sessions_daily', 'person_places_daily']) await this.db.run(`UPDATE ${table} SET group_name = '', group_id = 0 WHERE owner_id = ?`, [p.id]);
        await this.forgetChat(p.name, p.id);
      }
      return found;
    });
  }

  /** Everything Chat and the peer stores keep for a deleted person (#1051); the same set as the SQLite adapter's `forgetChat`. The peer rows go by the person's id, never the name (#1284). */
  private async forgetChat(name: string, personId: number): Promise<void> {
    // The conversations of people and agents (#1278): they leave each one, and one left with no person goes with its messages.
    await removePersonOf(this.db, personId);
    const pk = personKeyOf(personId);
    // The pins of the messages that go, and the person's own acknowledgements of pin notices (#1036).
    await dropPinsOf(this.db, 'peer_messages', 'owner_id = ? OR from_session = ? OR to_session = ?', [personId, pk, pk]);
    await dropPinsOf(this.db, 'group_messages', 'owner_id = ?', [personId]);
    await this.db.run('DELETE FROM chat_pin_notice_acks WHERE person_id = ?', [personId]);
    for (const table of ['peer_messages', 'peer_rights', 'peer_requests', 'peer_owner_settings']) await this.db.run(`DELETE FROM ${table} WHERE owner_id = ?`, [personId]);
    await this.db.run('DELETE FROM peer_messages WHERE from_session = ? OR to_session = ?', [pk, pk]);
    await this.db.run('DELETE FROM peer_rights WHERE from_key = ?', [pk]);
    await this.db.run('DELETE FROM peer_requests WHERE from_key = ?', [pk]);
    // What Chat keeps for the person is found by their id (#1284), never by their name: a new person of the same name has a different id and starts with none of it.
    await this.db.run('DELETE FROM group_messages WHERE owner_id = ?', [personId]);
    // The channels they opened stay, public like General, but no longer name them as the opener, so a new person of the same name cannot edit them (#1035).
    await this.db.run('UPDATE public_channels SET created_by_id = NULL WHERE created_by_id = ?', [personId]);
    await this.db.run('DELETE FROM chat_read_state WHERE person_id = ?', [personId]);
    // An Admin who is deleted no longer has to answer a request to delete a group channel (#1496).
    await this.db.run('DELETE FROM channel_delete_answers WHERE person_id = ?', [personId]);
    // What they were told of a group's changes is theirs alone, so none of it is kept and none can be acknowledged (#1488).
    await forgetNotices(this.db, personId);
    // The agents they joined to a group channel go; their messages in it stay, with the author id kept (DECISIONS 77), and nobody matches that id now (#1486).
    await this.db.run('DELETE FROM gchannel_agents WHERE owner_id = ?', [personId]);
    // Their own flags (a paused or disconnected group or channel) go too, so a new person of the same name does not start paused.
    // order-insensitive: each flag is deleted on its own key.
    for (const s of await this.db.all<{ key: string }>("SELECT key FROM settings WHERE substr(key, 1, 10) = 'chat.flag.' ORDER BY key")) {
      if (isFlagOfPerson(s.key.slice(FLAG_PREFIX.length), personId)) await this.db.run('DELETE FROM settings WHERE key = ?', [s.key]);
    }
    // The Admin records owed only to this person can never be seen, so they go; one owed to others too stays for them (#1051). One that names nobody is not theirs.
    // The records still owed to this person are found by the person (#1061); one they have already seen is not owed and stays by retention.
    const owed = await this.db.all<{ thread: string; admin_key: string; started_at: number; people: string }>(
      'SELECT r.thread, r.admin_key, r.started_at, r.people FROM chat_admin_owed o JOIN chat_admin_reads r ON r.thread = o.thread AND r.admin_key = o.admin_key AND r.started_at = o.started_at WHERE o.person_id = ? ORDER BY r.thread, r.started_at, r.admin_key',
      [personId],
    );
    await this.db.run('DELETE FROM chat_admin_owed WHERE person_id = ?', [personId]);
    for (const r of owed) {
      const out = withoutPerson(r, personId);
      if (out === 'none') continue;
      if (out === 'drop') await this.db.run('DELETE FROM chat_admin_reads WHERE thread = ? AND admin_key = ? AND started_at = ?', [r.thread, r.admin_key, r.started_at]);
      else await this.db.run('UPDATE chat_admin_reads SET people = ? WHERE thread = ? AND admin_key = ? AND started_at = ?', [out.people, r.thread, r.admin_key, r.started_at]);
    }
  }

  touch(personId: number, address: string | null, now: number, machine?: { name: string; id: string } | null): Promise<void> {
    return this.db.tx(async () => {
      await this.db.run('UPDATE people SET last_report_at = ? WHERE id = ?', [now, personId]);
      const label = machine ? `${machine.name} (${machine.id.slice(0, 4)})` : address;
      if (!label) return;
      await this.db.run(
        `INSERT INTO person_machines (person_id, machine, last_seen_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE last_seen_at = VALUES(last_seen_at)`,
        [personId, label.slice(0, 120), now],
      );
      await this.db.run('DELETE FROM person_machines WHERE person_id = ? AND last_seen_at < ?', [personId, now - MACHINE_MAX_AGE_MS]);
      await this.db.run(
        // The newest are read in a derived table: MariaDB takes neither a LIMIT inside IN nor a subquery on the table it deletes from.
        `DELETE FROM person_machines WHERE person_id = ? AND machine NOT IN
           (SELECT machine FROM (SELECT machine FROM person_machines WHERE person_id = ? ORDER BY last_seen_at DESC, machine LIMIT ?) kept)`,
        [personId, personId, MACHINES_KEPT],
      );
    });
  }

  // ---- memberships (#1390) --------------------------------------------------------------------

  /** One row of `group_changes`: a membership added or removed, or (with no person) the archive or unarchive of the group, which the group's channel shows as a permanent line. */
  private async recordChange(personId: number, g: { id: number; name: string }, action: NoticeAction | 'renamed', now: number, by: ChangeBy): Promise<number> {
    const r = await this.db.get<{ id: number }>('INSERT INTO group_changes (t, person_id, group_id, group_name, action, by_id, by_name) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id', [now, personId, g.id, g.name, action, by.id, by.name.slice(0, 80)]);
    return Number(r!.id);
  }

  /** One line, and in the same transaction who is told of it (#1488): the current members of the group's channel (not the one who acted), and the person removed or revoked. */
  private async announce(personId: number, g: { id: number; name: string }, action: NoticeAction, now: number, by: ChangeBy, gone = false): Promise<void> {
    const changeId = await this.recordChange(personId, g, action, now, by);
    await recordTold(this.db, { changeId, groupId: g.id, action, subject: personId === NO_PERSON ? null : personId, by: by.id, gone });
  }

  /** Ends the open asks to maintain a project that this change of membership settles (#1404), in the step that made it: those of people who are no longer members, and of members who became Admins. */
  private async settleAsks(now: number): Promise<void> {
    for (const sql of SETTLE_ASKS) await this.db.run(sql, [now]);
  }

  private async join(personId: number, g: { id: number; name: string }, now: number, by: ChangeBy): Promise<void> {
    await this.db.run('INSERT INTO person_groups (person_id, group_id, added_at) VALUES (?, ?, ?)', [personId, g.id, now]);
    await this.settleAsks(now);
    const changeId = await this.recordChange(personId, g, 'added', now, by);
    // A group that now has two members has a channel, and keeps it however few it has after (#1486); it is told once it has one.
    await ensureChannel(this.db, g.id, g.name, now);
    await recordTold(this.db, { changeId, groupId: g.id, action: 'added', subject: personId, by: by.id });
  }

  /** The person and group of one change, after the checks both directions share. Null when either does not exist. */
  private async change(personId: number, groupId: number, now: number): Promise<{ person: PersonRow; group: { id: number; name: string }; member: boolean } | null> {
    checkTime(now, 'A change time');
    const person = await this.getPerson(personId);
    const group = await this.getGroup(groupId);
    if (!person || !group) return null;
    if (person.revokedAt !== null) throw new PeopleError('invalid', REVOKED_GROUPS_WORDS);
    return { person, group, member: await this.isMember(personId, groupId) };
  }

  async addToGroup(personId: number, groupId: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<MembershipResult | null> {
    return await this.db.tx(async () => {
      const c = await this.change(personId, groupId, now);
      if (!c) return null;
      if (!c.member) await this.join(personId, c.group, now, by);
      return { personName: c.person.name, groupName: c.group.name, changed: !c.member };
    });
  }

  async removeFromGroup(personId: number, groupId: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<MembershipResult | null> {
    return await this.db.tx(async () => {
      const c = await this.change(personId, groupId, now);
      if (!c) return null;
      if (c.member) {
        if (groupId === (await this.administratorsGroupId())) await this.assertNotLastAdministrator(personId);
        await this.db.run('DELETE FROM person_groups WHERE person_id = ? AND group_id = ?', [personId, groupId]);
        await this.settleAsks(now);
        await this.announce(personId, c.group, 'removed', now, by);
      }
      return { personName: c.person.name, groupName: c.group.name, changed: c.member };
    });
  }

  async membershipChanges(opts: Partial<PageIn>): Promise<Paged<MembershipChangeRow>> {
    const { page, pageSize } = clampPage(opts);
    const total = (await this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM group_changes WHERE action IN ('added', 'removed')"))!.n;
    const rows = await this.db.all<{ id: number; t: number; person_id: number; group_id: number; group_name: string; action: 'added' | 'removed'; by_id: number | null; by_name: string }>(
      "SELECT id, t, person_id, group_id, group_name, action, by_id, by_name FROM group_changes WHERE action IN ('added', 'removed') ORDER BY id DESC LIMIT ? OFFSET ?",
      [pageSize, (page - 1) * pageSize],
    );
    return { total, page, pageSize, rows: rows.map((r) => ({ id: r.id, t: r.t, personId: r.person_id, groupId: r.group_id, groupName: r.group_name, action: r.action, byId: r.by_id, byName: r.by_name })) };
  }

  groupNoticesOwed(personId: number): Promise<GroupNotice[]> {
    return noticesOwed(this.db, personId);
  }

  async acknowledgeGroupNotice(changeId: number, personId: number, now = Date.now()): Promise<boolean> {
    checkTime(now, 'An acknowledgement time');
    return await acknowledgeNotice(this.db, changeId, personId, now);
  }

  // ---- lists ----------------------------------------------------------------------------------

  async list(opts: ListIn<(typeof PEOPLE_SORTS)[number]>): Promise<Paged<PersonListRow>> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    // EXISTS and never a join, so a person in several matching groups is one row and counted once.
    const where = q
      ? `WHERE p.name_lower LIKE :like ${LIKE_ESCAPE}
           OR EXISTS (SELECT 1 FROM person_groups s JOIN groups g ON g.id = s.group_id WHERE s.person_id = p.id AND ${LIVE} AND g.name_lower LIKE :like ${LIKE_ESCAPE})
           OR EXISTS (SELECT 1 FROM person_machines m WHERE m.person_id = p.id AND ${asciiLower('m.machine')} LIKE :like ${LIKE_ESCAPE})`
      : '';
    const params: Record<string, Param> = q ? { like: likeTerm(q) } : {};
    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM people p ${where}`, params))!.n;
    const by = PEOPLE_BY[sortOf(PEOPLE_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = await this.db.all<DbPerson & DbMembership & { machine_count: number }>(
      `SELECT p.*, ${MEMBERSHIP}, (SELECT COUNT(*) FROM person_machines m WHERE m.person_id = p.id) AS machine_count, ${by} AS sort_key
       FROM people p ${where} ORDER BY sort_key ${dir}, p.name_lower, p.id LIMIT :limit OFFSET :offset`,
      { ...params, admins: (await this.administratorsGroupId()) ?? 0, limit: pageSize, offset: (page - 1) * pageSize },
    );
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

  async membershipOf(personId: number): Promise<PersonMembership | undefined> {
    const r = await this.db.get<DbMembership & { id: number; name: string; revoked_at: number | null }>(
      `SELECT p.id AS id, p.name AS name, p.revoked_at AS revoked_at, ${MEMBERSHIP} FROM people p WHERE p.id = :id`,
      { id: personId, admins: (await this.administratorsGroupId()) ?? 0 },
    );
    return r && { id: r.id, name: r.name, revokedAt: r.revoked_at, ...toMembership(r) };
  }

  async groupsOfPerson(personId: number, opts: ListIn<(typeof GROUP_SORTS)[number]>): Promise<Paged<PersonGroupRow>> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `WHERE pg.person_id = :person AND ${LIVE}${q ? ` AND g.name_lower LIKE :like ${LIKE_ESCAPE}` : ''}`;
    const params: Record<string, Param> = { person: personId, ...(q ? { like: likeTerm(q) } : {}) };
    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM person_groups pg JOIN groups g ON g.id = pg.group_id ${where}`, params))!.n;
    const by = GROUP_BY[sortOf(GROUP_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const adminsId = await this.administratorsGroupId();
    const rows = await this.db.all<{ id: number; name: string; added_at: number; member_count: number }>(
      `SELECT g.id AS id, g.name AS name, pg.added_at AS added_at, (SELECT COUNT(*) FROM person_groups c WHERE c.group_id = g.id) AS member_count, ${by} AS sort_key
       FROM person_groups pg JOIN groups g ON g.id = pg.group_id ${where} ORDER BY sort_key ${dir}, g.name_lower, g.id LIMIT :limit OFFSET :offset`,
      { ...params, limit: pageSize, offset: (page - 1) * pageSize },
    );
    return { total, page, pageSize, rows: rows.map((g) => ({ id: g.id, name: g.name, builtIn: g.id === adminsId, memberCount: g.member_count, addedAt: g.added_at })) };
  }

  async machinesOfPerson(personId: number, opts: ListIn<(typeof MACHINE_SORTS)[number]>): Promise<Paged<MachineRow>> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `WHERE person_id = :person${q ? ` AND ${asciiLower('machine')} LIKE :like ${LIKE_ESCAPE}` : ''}`;
    const params: Record<string, Param> = { person: personId, ...(q ? { like: likeTerm(q) } : {}) };
    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM person_machines ${where}`, params))!.n;
    const by = MACHINE_BY[sortOf(MACHINE_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = await this.db.all<{ machine: string; last_seen_at: number }>(
      `SELECT machine, last_seen_at FROM person_machines ${where} ORDER BY ${by} ${dir}, ${asciiLower('machine')}, machine LIMIT :limit OFFSET :offset`,
      { ...params, limit: pageSize, offset: (page - 1) * pageSize },
    );
    return { total, page, pageSize, rows: rows.map((m) => ({ name: m.machine, lastSeenAt: m.last_seen_at })) };
  }

  async membersOfGroup(groupId: number, opts: ListIn<(typeof MEMBER_SORTS)[number]>): Promise<Paged<PersonMembership>> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `WHERE pg.group_id = :group AND EXISTS (SELECT 1 FROM groups g WHERE g.id = pg.group_id AND ${LIVE})${q ? ` AND p.name_lower LIKE :like ${LIKE_ESCAPE}` : ''}`;
    const params: Record<string, Param> = { group: groupId, ...(q ? { like: likeTerm(q) } : {}) };
    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM person_groups pg JOIN people p ON p.id = pg.person_id ${where}`, params))!.n;
    const by = MEMBER_BY[sortOf(MEMBER_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = await this.db.all<DbMembership & { id: number; name: string; revoked_at: number | null }>(
      `SELECT p.id AS id, p.name AS name, p.revoked_at AS revoked_at, ${MEMBERSHIP}, ${by} AS sort_key
       FROM person_groups pg JOIN people p ON p.id = pg.person_id ${where} ORDER BY sort_key ${dir}, p.name_lower, p.id LIMIT :limit OFFSET :offset`,
      { ...params, admins: (await this.administratorsGroupId()) ?? 0, limit: pageSize, offset: (page - 1) * pageSize },
    );
    return { total, page, pageSize, rows: rows.map((r) => ({ id: r.id, name: r.name, revokedAt: r.revoked_at, ...toMembership(r) })) };
  }

  async pickGroups(opts: { q?: string; personId?: number; have?: readonly number[]; limit?: number }): Promise<Picks<GroupPick>> {
    const q = searchOf(opts.q);
    const have = groupIdList(opts.have ?? []).slice(0, MAX_GROUP_IDS);
    const like = { like: likeTerm(q) };
    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM groups g WHERE ${LIVE} AND g.name_lower LIKE :like ${LIKE_ESCAPE}`, like))!.n;
    const chosen = have.length ? `g.id IN (${have.map((_, i) => `:have${i}`).join(',')}) OR ` : '';
    const rows = await this.db.all<{ id: number; name: string; member_count: number; had: number }>(
      `SELECT g.id AS id, g.name AS name, (SELECT COUNT(*) FROM person_groups c WHERE c.group_id = g.id) AS member_count,
         CASE WHEN ${chosen}EXISTS (SELECT 1 FROM person_groups h WHERE h.group_id = g.id AND h.person_id = :person) THEN 1 ELSE 0 END AS had,
         CASE WHEN g.name_lower LIKE :starts ${LIKE_ESCAPE} THEN 0 ELSE 1 END AS later
       FROM groups g WHERE ${LIVE} AND g.name_lower LIKE :like ${LIKE_ESCAPE} ORDER BY had, later, g.name_lower, g.id LIMIT :limit`,
      { ...like, ...Object.fromEntries(have.map((id, i) => [`have${i}`, id])), person: opts.personId ?? 0, starts: `${escapeLike(q)}%`, limit: pickLimit(opts.limit) },
    );
    const adminsId = await this.administratorsGroupId();
    return { total, rows: rows.map((g) => ({ id: g.id, name: g.name, builtIn: g.id === adminsId, memberCount: g.member_count, has: g.had === 1 })) };
  }

  async pickPeople(opts: { q?: string; groupId: number; limit?: number }): Promise<Picks<PersonPick>> {
    const q = searchOf(opts.q);
    const like = { like: likeTerm(q) };
    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM people p WHERE p.name_lower LIKE :like ${LIKE_ESCAPE}`, like))!.n;
    const inIt = 'EXISTS (SELECT 1 FROM person_groups h WHERE h.person_id = p.id AND h.group_id = :group)';
    const rows = await this.db.all<{ id: number; name: string; revoked_at: number | null; group_count: number; had: number }>(
      `SELECT p.id AS id, p.name AS name, p.revoked_at AS revoked_at, (SELECT COUNT(*) FROM person_groups c JOIN groups cg ON cg.id = c.group_id WHERE c.person_id = p.id AND cg.archived_at IS NULL) AS group_count,
         CASE WHEN ${inIt} THEN 1 ELSE 0 END AS had,
         CASE WHEN p.revoked_at IS NOT NULL OR ${inIt} THEN 1 ELSE 0 END AS unusable,
         CASE WHEN p.name_lower LIKE :starts ${LIKE_ESCAPE} THEN 0 ELSE 1 END AS later
       FROM people p WHERE p.name_lower LIKE :like ${LIKE_ESCAPE} ORDER BY unusable, later, p.name_lower, p.id LIMIT :limit`,
      { ...like, group: opts.groupId, starts: `${escapeLike(q)}%`, limit: pickLimit(opts.limit) },
    );
    return { total, rows: rows.map((p) => ({ id: p.id, name: p.name, groupCount: p.group_count, revoked: p.revoked_at !== null, has: p.had === 1 })) };
  }

  // ---- groups ---------------------------------------------------------------------------------

  async createGroup(rawName: string, now = Date.now()): Promise<{ id: number; name: string }> {
    const name = groupNameOf(rawName);
    checkTime(now, 'A group time');
    return await this.db.tx(async () => {
      await this.assertNameFree(name, null);
      const r = await this.db.get<{ id: number }>('INSERT INTO groups (name, name_lower, created_at) VALUES (?, ?, ?) RETURNING id', [name, name, now]);
      return { id: r!.id, name };
    });
  }

  /** Throws `duplicate` when another group (not `except`) or a public channel has this folded name: the two share one list (#1504). */
  private async assertNameFree(name: string, except: number | null): Promise<void> {
    const other = await this.db.get<{ id: number }>('SELECT id FROM groups WHERE name_lower = ?', [name]);
    if (other && other.id !== except) throw new PeopleError('duplicate', 'That group already exists');
    if (await this.db.get('SELECT 1 AS x FROM public_channels WHERE name = ?', [name])) throw new PeopleError('duplicate', `There is already a channel named ${name}.`);
  }

  async renameGroup(id: number, rawName: string, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<{ id: number; name: string }> {
    const name = groupNameOf(rawName);
    checkTime(now, 'A group time');
    return await this.db.tx(async () => {
      const row = await this.db.get<{ name: string; archived_at: number | null }>('SELECT name, archived_at FROM groups WHERE id = ?', [id]);
      if (!row) throw new PeopleError('not_found', 'That group does not exist');
      // An archived group keeps `<name>-<archiveEpoch>` until it is unarchived (#1486), so it is refused with a reason of its own (#1487).
      if (row.archived_at !== null) throw new PeopleError('archived', 'That group is archived (deleted) and cannot be renamed. Unarchive it first.');
      if (id === (await this.administratorsGroupId())) throw new PeopleError('invalid', `${ADMINISTRATORS_GROUP} is built in and cannot be renamed`);
      await this.assertNameFree(name, id);
      await this.db.run('UPDATE groups SET name = ?, name_lower = ? WHERE id = ?', [name, name, id]);
      // Its channel is named after it, under the same id (#1486).
      await this.db.run('UPDATE gchannels SET name = ? WHERE id = ?', [name, id]);
      // One permanent line in the channel, from `group_changes` and written in this step. The name it already has changes nothing, so it writes none.
      if (row.name !== name) await this.recordChange(NO_PERSON, { id, name: renameNames(row.name, name) }, 'renamed', now, by);
      return { id, name };
    });
  }

  async groupRenames(): Promise<GroupRenameRow[]> {
    const rows = await this.db.all<{ seq: number; t: number; group_id: number; old_name: string; new_name: string }>('SELECT seq, t, group_id, old_name, new_name FROM group_renames ORDER BY seq');
    return rows.map((r) => ({ seq: Number(r.seq), t: Number(r.t), groupId: Number(r.group_id), from: r.old_name, to: r.new_name }));
  }

  getGroup(id: number): Promise<{ id: number; name: string } | undefined> {
    return this.db.get<{ id: number; name: string }>('SELECT id, name FROM groups WHERE id = ? AND archived_at IS NULL', [id]);
  }

  async groupSummary(id: number): Promise<GroupSummary | undefined> {
    const g = await this.db.get<DbGroupCounts & { only_count: number }>(
      `SELECT ${GROUP_COUNTS},
         (SELECT COUNT(*) FROM person_groups s WHERE s.group_id = g.id AND NOT EXISTS (SELECT 1 FROM person_groups o JOIN groups og ON og.id = o.group_id WHERE o.person_id = s.person_id AND o.group_id <> s.group_id AND og.archived_at IS NULL)) AS only_count
       FROM groups g WHERE g.id = ? AND ${LIVE}`,
      [id],
    );
    return g && { ...toGroupRow(g, (await this.administratorsGroupId()) ?? 0), onlyGroupCount: g.only_count };
  }

  async deleteGroup(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<{ id: number; name: string }[] | null> {
    if (id === (await this.administratorsGroupId())) throw new PeopleError('invalid', `${ADMINISTRATORS_GROUP} is built in and cannot be deleted`);
    checkTime(now, 'A deletion time');
    return await this.db.tx(async () => {
      const group = await this.getGroup(id);
      if (!group) return null;
      const members = await this.db.all<{ id: number; name: string }>('SELECT p.id AS id, p.name AS name FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = ? ORDER BY p.name_lower, p.id', [id]);
      const archivedName = `${group.name}-${now}`;
      await this.db.run('UPDATE groups SET name = ?, name_lower = ?, archived_at = ? WHERE id = ?', [archivedName, archivedName, now, id]);
      await this.settleAsks(now);
      // A group of fewer than two members has no channel and is archived all the same, so its id stays for its spend history; it is unarchived and listed like any other, and its maintainers and the Admins are told (#1433).
      await this.db.run('UPDATE gchannels SET archived_at = ?, archived_by_id = ?, archived_by_name = ? WHERE id = ? AND archived_at IS NULL', [now, by.id, by.name.slice(0, 80), id]);
      await this.announce(NO_PERSON, group, 'archived', now, by);
      return members.map((p) => ({ id: p.id, name: p.name }));
    });
  }

  async unarchiveGroup(id: number, now = Date.now(), by: ChangeBy = SERVER_CHANGE): Promise<{ id: number; name: string } | null> {
    checkTime(now, 'An unarchive time');
    return await this.db.tx(async () => {
      // Any archived group, a group with no channel (fewer than two people) included (#1433): the name to restore is its channel's, or the one the archive put a time after.
      const g = await this.db.get<{ name: string; archived_at: number; channel: string | null; channel_id: number | null }>(
        `SELECT g.name AS name, g.archived_at AS archived_at, c.name AS channel, c.id AS channel_id FROM ${ARCHIVED_FROM} WHERE g.id = ? AND ${ARCHIVED_WHERE}`, [id],
      );
      if (!g) return null;
      const name = g.channel ?? nameBeforeArchive(g.name, Number(g.archived_at));
      // An open request to delete the group for good blocks it (#1496); an ended one goes.
      await clearForUnarchive(this.db, id, now);
      await this.assertNameFree(name, id);
      await this.db.run('UPDATE groups SET name = ?, name_lower = ?, archived_at = NULL WHERE id = ?', [name, name, id]);
      // A group with no channel has no channel to change, and its maintainers and the Admins are told all the same (#1433).
      if (g.channel_id !== null) {
        await this.db.run('UPDATE gchannels SET archived_at = NULL, archived_by_id = NULL, archived_by_name = NULL, unarchived_at = ?, unarchived_by_id = ?, unarchived_by_name = ? WHERE id = ?', [now, by.id, by.name.slice(0, 80), id]);
      }
      await this.announce(NO_PERSON, { id, name }, 'unarchived', now, by);
      return { id, name };
    });
  }

  async listArchivedChannels(opts: ListIn<(typeof ARCHIVED_CHANNEL_SORTS)[number]>): Promise<Paged<ArchivedChannelRow>> {
    const { page, pageSize } = clampPage(opts);
    const q = searchOf(opts.q);
    const where = `${ARCHIVED_WHERE}${q ? ` AND (g.name_lower LIKE :like ${LIKE_ESCAPE} OR c.name LIKE :like ${LIKE_ESCAPE})` : ''}`;
    const params: Record<string, string | number> = q ? { like: likeTerm(q) } : {};
    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${ARCHIVED_FROM} WHERE ${where}`, params))!.n;
    const by = ARCHIVED_BY[sortOf(ARCHIVED_CHANNEL_SORTS, opts.sort)];
    const rows = await this.db.all<DbArchivedChannel>(
      `SELECT ${ARCHIVED_COLS}, ${by} AS sort_key FROM ${ARCHIVED_FROM} WHERE ${where} ORDER BY sort_key ${direction(opts.dir)}, g.name_lower, g.id LIMIT :limit OFFSET :offset`,
      { ...params, limit: pageSize, offset: (page - 1) * pageSize },
    );
    const requests = await requestsOf(this.db, rows.map((r) => Number(r.id)));
    return { total: Number(total), page, pageSize, rows: rows.map((r) => toArchivedChannel(r, requests.get(Number(r.id)) ?? null)) };
  }

  requestChannelDelete(groupId: number, personId: number, now = Date.now()): Promise<ChannelDeleteResult> {
    return this.db.tx(() => requestChannelDelete(this.db, groupId, personId, now));
  }

  answerChannelDelete(groupId: number, personId: number, answer: 'approve' | 'refuse', now = Date.now()): Promise<ChannelDeleteResult> {
    return this.db.tx(() => answerChannelDelete(this.db, groupId, personId, answer, now));
  }

  cancelChannelDelete(groupId: number, personId: number): Promise<{ name: string }> {
    return this.db.tx(() => cancelChannelDelete(this.db, groupId, personId));
  }

  expireChannelDeletes(now = Date.now()): Promise<{ id: number; name: string }[]> {
    return this.db.tx(() => expireChannelDeletes(this.db, now));
  }

  getChannelDelete(groupId: number): Promise<ChannelDeleteRequest | null> {
    return getChannelDelete(this.db, groupId);
  }

  async listGroups(opts: ListIn<(typeof GROUP_SORTS)[number]>): Promise<Paged<GroupListRow>> {
    const { page, pageSize } = clampPage(opts);
    const total = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM groups WHERE archived_at IS NULL'))!.n;
    const by = GROUP_BY[sortOf(GROUP_SORTS, opts.sort)];
    const dir = direction(opts.dir);
    const rows = await this.db.all<DbGroupCounts>(`SELECT ${GROUP_COUNTS}, ${by} AS sort_key FROM groups g WHERE ${LIVE} ORDER BY sort_key ${dir}, g.name_lower, g.id LIMIT ? OFFSET ?`, [pageSize, (page - 1) * pageSize]);
    const adminsId = (await this.administratorsGroupId()) ?? 0;
    return { total, page, pageSize, rows: rows.map((g) => toGroupRow(g, adminsId)) };
  }

  async allGroups(): Promise<{ id: number; name: string; builtIn: boolean }[]> {
    const adminsId = await this.administratorsGroupId();
    const rows = await this.db.all<{ id: number; name: string }>('SELECT id, name FROM groups WHERE archived_at IS NULL ORDER BY name_lower');
    return rows.map((g) => ({ ...g, builtIn: g.id === adminsId }));
  }

  // ---- administrators (issue #172) -------------------------------------------------------------

  async administratorsGroupId(): Promise<number | null> {
    return (await this.db.get<{ id: number }>('SELECT id FROM groups WHERE built_in = 1'))?.id ?? null;
  }

  async isAdministrator(personId: number): Promise<boolean> {
    const p = await this.getPerson(personId);
    const adminsId = await this.administratorsGroupId();
    return !!p && p.revokedAt === null && adminsId !== null && (await this.isMember(personId, adminsId));
  }

  async findAdministratorByToken(token: string): Promise<PersonRow | undefined> {
    const parsed = parsePersonToken(token);
    if (!parsed) return undefined;
    const p = await this.findByKeyId(parsed.keyId);
    if (!p || !tokenMatches(token, p.tokenHash)) return undefined;
    return (await this.isAdministrator(p.id)) ? p : undefined;
  }

  // ---- settings and log -----------------------------------------------------------------------

  /** Never pass a token or the admin secret in `detail`. */
  async log(kind: string, detail: string, source: string, now = Date.now(), actor: string | null = null): Promise<void> {
    checkTime(now, 'A log time');
    await this.db.run('INSERT INTO admin_log (t, kind, detail, source, actor) VALUES (?, ?, ?, ?, ?)', [now, kind.slice(0, 40), detail.slice(0, 300), source.slice(0, 80), actor === null ? null : actor.slice(0, 80)]);
  }

  async listLog(opts: Partial<PageIn>): Promise<Paged<LogRow>> {
    const { page, pageSize } = clampPage(opts);
    const total = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM admin_log'))!.n;
    const rows = await this.db.all<LogRow>('SELECT id, t, kind, detail, source, actor FROM admin_log ORDER BY id DESC LIMIT ? OFFSET ?', [pageSize, (page - 1) * pageSize]);
    return { total, page, pageSize, rows };
  }
}

export const mariaPeople = (db: MariaDbConn): PeopleStoreApi => new MariaPeopleStore(db);
