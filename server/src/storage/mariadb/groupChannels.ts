// The group channels on MariaDB (#1486, DECISIONS 88): the SQLite store's logic over `MariaDbConn`. `gchannels` (one row per channel, with the id of its group), `gchannel_messages` and `gchannel_agents`. The
// membership lines of a channel are not stored here: they are read from `group_changes` and merged with the messages by time. Access is worked out from `person_groups` and `people.revoked_at` each time
// a channel is read or written, and an archived channel is not found by anyone. Every call that reads then writes is one transaction, and the gate in `MariaDbConn.tx` takes them one at a time.
import { pageSize } from '../peerText.js';
import { checkAuthorKind, heldLikes, holdsHeld, mentionLike, mentionsOf, newChannelId, refuseChange, toChannelMessage, toReplyCounts, withMentionState, type DbChannelRow, type DbReplyCount } from '../chatRows.js';
import {
  CHANNEL_LINE_ACTIONS, GCH_COLS, NOT_FOUND, authorOf, copyLike, decodePlace, firstCopy, linesBefore, mentionedSince, mergePage, messagesBefore, threadPlacePage, toGroupChannel, toGroupChannelAgent,
  type DbChannelRowIn, type DbGroupChannel, type DbGroupChannelAgent, type DbLine, type MentionPatch,
} from '../groupChannelRows.js';
import type { ChannelChange, ChannelMessage, ChannelPostInput, ChannelThreadPage, GroupChannel, GroupChannelAgent, GroupChannelPage, GroupChannelsApi, MentionState, ReplyCounts } from '../types.js';
import { LIKE_ESCAPE, type MariaDbConn } from './conn.js';
import { NOT_KEPT, isPinned, orphanReplies } from './chatPins.js';
import { chunksOf } from '../batches.js';

/** A current member of a live channel: a person of the group whose token is not revoked. */
const MEMBER = `SELECT 1 AS x FROM gchannels c JOIN person_groups pg ON pg.group_id = c.id JOIN people p ON p.id = pg.person_id
  WHERE c.id = ? AND c.archived_at IS NULL AND pg.person_id = ? AND p.revoked_at IS NULL`;

/**
 * Makes the channel of a group when the group has two current members or more (a revoked person does not count) and has none yet, or when it is the built-in Administrators group, whose channel always exists (#1493).
 * The channel's id is the group's; its name is the group's now. Called inside the transaction that adds the member.
 */
export async function ensureChannel(db: MariaDbConn, groupId: number, name: string, at: number): Promise<void> {
  const members = Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM person_groups c JOIN people cp ON cp.id = c.person_id WHERE c.group_id = ? AND cp.revoked_at IS NULL', [groupId]))!.n);
  const builtIn = Boolean(await db.get('SELECT 1 AS x FROM "groups" WHERE id = ? AND built_in = 1', [groupId]));
  if ((members < 2 && !builtIn) || (await db.get('SELECT 1 AS x FROM gchannels WHERE id = ?', [groupId]))) return;
  await db.run('INSERT INTO gchannels (id, name, created_at) VALUES (?, ?, ?)', [groupId, name, at]);
}

/** A person restored (a new token, a reissued certificate) may be the second current member of a group: makes the channel of each live group of theirs that now has two and none. Called inside the transaction. */
export async function ensureChannelsOf(db: MariaDbConn, personId: number, at: number): Promise<void> {
  const groups = await db.all<{ id: number; name: string }>('SELECT g.id AS id, g.name AS name FROM person_groups pg JOIN "groups" g ON g.id = pg.group_id WHERE pg.person_id = ? AND g.archived_at IS NULL ORDER BY g.id', [personId]);
  for (const g of groups) await ensureChannel(db, g.id, g.name, at);
}

class MariaGroupChannels {
  constructor(
    private readonly db: MariaDbConn,
    private readonly scope: () => Promise<string>,
    private readonly now: () => number,
  ) {}

  private live(groupId: number): Promise<DbGroupChannel | undefined> {
    return this.db.get<DbGroupChannel>('SELECT id, name, created_at, unarchived_at FROM gchannels WHERE id = ? AND archived_at IS NULL', [groupId]);
  }

  private async member(groupId: number, personId: number): Promise<boolean> {
    return (await this.db.get(MEMBER, [groupId, personId])) !== undefined;
  }

  private async agentAccess(groupId: number, sessionId: string): Promise<boolean> {
    const r = await this.db.get(
      `SELECT 1 AS x FROM gchannels c JOIN gchannel_agents a ON a.channel_id = c.id JOIN person_groups pg ON pg.group_id = c.id AND pg.person_id = a.owner_id JOIN people p ON p.id = pg.person_id
       WHERE c.id = ? AND c.archived_at IS NULL AND a.session_id = ? AND p.revoked_at IS NULL`,
      [groupId, sessionId],
    );
    return r !== undefined;
  }

  async get(groupId: number): Promise<GroupChannel | null> {
    const r = await this.live(groupId);
    return r ? toGroupChannel(r) : null;
  }

  async listFor(personId: number): Promise<GroupChannel[]> {
    const rows = await this.db.all<DbGroupChannel>(
      `SELECT c.id AS id, c.name AS name, c.created_at AS created_at, c.unarchived_at AS unarchived_at FROM gchannels c JOIN person_groups pg ON pg.group_id = c.id JOIN people p ON p.id = pg.person_id
       WHERE pg.person_id = ? AND p.revoked_at IS NULL AND c.archived_at IS NULL ORDER BY c.name, c.id`,
      [personId],
    );
    return rows.map(toGroupChannel);
  }

  isMember(groupId: number, personId: number): Promise<boolean> {
    return this.member(groupId, personId);
  }

  joinAgent(groupId: number, sessionId: string, ownerId: number, now: number): Promise<'joined' | 'already' | 'refused'> {
    return this.db.tx(async () => {
      if (!(await this.live(groupId)) || !(await this.member(groupId, ownerId))) return 'refused' as const;
      const have = await this.db.get<{ owner_id: number }>('SELECT owner_id FROM gchannel_agents WHERE channel_id = ? AND session_id = ?', [groupId, sessionId]);
      if (have) return Number(have.owner_id) === ownerId ? ('already' as const) : ('refused' as const);
      await this.db.run('INSERT INTO gchannel_agents (channel_id, session_id, owner_id, added_at) VALUES (?, ?, ?, ?)', [groupId, sessionId, ownerId, now]);
      return 'joined' as const;
    });
  }

  async leaveAgent(groupId: number, sessionId: string, ownerId: number): Promise<boolean> {
    return (await this.db.run('DELETE FROM gchannel_agents WHERE channel_id = ? AND session_id = ? AND owner_id = ?', [groupId, sessionId, ownerId])) > 0;
  }

  async agents(groupId: number): Promise<GroupChannelAgent[]> {
    if (!(await this.live(groupId))) return [];
    const rows = await this.db.all<DbGroupChannelAgent>(
      `SELECT a.session_id AS session_id, a.owner_id AS owner_id, a.added_at AS added_at,
         CASE WHEN EXISTS (SELECT 1 FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = a.channel_id AND pg.person_id = a.owner_id AND p.revoked_at IS NULL) THEN 1 ELSE 0 END AS active
       FROM gchannel_agents a WHERE a.channel_id = ? ORDER BY a.added_at, a.session_id`,
      [groupId],
    );
    return rows.map(toGroupChannelAgent);
  }

  agentHasAccess(groupId: number, sessionId: string): Promise<boolean> {
    return this.agentAccess(groupId, sessionId);
  }

  async page(groupId: number, reader: number | 'admin', opts: { before?: string | null; limit: number }): Promise<GroupChannelPage | null> {
    if (!(await this.live(groupId)) || (reader !== 'admin' && !(await this.member(groupId, reader)))) return null;
    const cursor = opts.before === undefined || opts.before === null ? null : decodePlace(opts.before);
    const limit = pageSize(opts.limit);
    const mb = messagesBefore(cursor);
    const lb = linesBefore(cursor);
    const messages = await this.db.all<DbChannelRow>(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND thread_of IS NULL AND ${mb.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`, [groupId, ...mb.args, limit + 1]);
    const actions = CHANNEL_LINE_ACTIONS.map((a) => `'${a}'`).join(', ');
    const lines = await this.db.all<DbLine>(
      `SELECT id, t, action, person_id, (SELECT p.name FROM people p WHERE p.id = group_changes.person_id) AS person_name, group_name, by_id, by_name FROM group_changes
       WHERE group_id = ? AND action IN (${actions}) AND ${lb.sql} ORDER BY t DESC, id DESC LIMIT ?`,
      [groupId, ...lb.args, limit + 1],
    );
    return mergePage(messages, lines, limit, (r) => ({ kind: 'message', message: toChannelMessage(r) }));
  }

  async threadPage(groupId: number, reader: number | 'admin', root: string, opts: { before?: string | null; limit: number }): Promise<ChannelThreadPage | null> {
    if (!(await this.live(groupId)) || (reader !== 'admin' && !(await this.member(groupId, reader)))) return null;
    const cursor = opts.before === undefined || opts.before === null ? null : decodePlace(opts.before);
    const limit = pageSize(opts.limit);
    const mb = messagesBefore(cursor);
    const rows = await this.db.all<DbChannelRow>(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND thread_of = ? AND ${mb.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`, [groupId, root, ...mb.args, limit + 1]);
    const total = Number(((await this.db.get<{ n: number | string | bigint }>('SELECT COUNT(*) AS n FROM gchannel_messages WHERE channel_id = ? AND thread_of = ?', [groupId, root])) as { n: number | string | bigint }).n);
    return threadPlacePage(rows, limit, total);
  }

  async replyCounts(groupId: number, reader: number | 'admin', roots: readonly string[]): Promise<ReplyCounts | null> {
    if (!(await this.live(groupId)) || (reader !== 'admin' && !(await this.member(groupId, reader)))) return null;
    const rows: DbReplyCount[] = [];
    for (const part of chunksOf([...new Set(roots)])) {
      // order-insensitive: `toReplyCounts` puts the rows into a map by root.
      rows.push(...(await this.db.all<DbReplyCount>(`SELECT thread_of, COUNT(*) AS n, MAX(created_at) AS last FROM gchannel_messages WHERE channel_id = ? AND thread_of IN (${part.map(() => '?').join(', ')}) GROUP BY thread_of ORDER BY thread_of`, [groupId, ...part])));
    }
    return toReplyCounts(rows);
  }

  private byId(groupId: number, id: string): Promise<DbChannelRow | undefined> {
    return this.db.get<DbChannelRow>(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE id = ? AND channel_id = ?`, [id, groupId]);
  }

  post(groupId: number, input: ChannelPostInput): Promise<ChannelMessage | null> {
    return this.db.tx(async () => {
      const kind = checkAuthorKind(input.authorKind);
      const at = this.now();
      const mentions = mentionsOf(input, at);
      if (!(await this.live(groupId))) return null;
      const who = authorOf(input);
      if (who.kind === 'none' || !(who.kind === 'person' ? await this.member(groupId, who.personId) : await this.agentAccess(groupId, who.sessionId))) return null;
      const id = newChannelId('gch', await this.scope());
      // `seq` is the next number in the table: the gate in `MariaDbConn.tx` lets one transaction at a time reach this insert.
      await this.db.run(
        `INSERT INTO gchannel_messages (id, channel_id, author_kind, author_ref, author_name, text, created_at, issue, project, milestone, reply_to, thread_of, mentions_json, author_id, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM gchannel_messages))`,
        [id, groupId, kind, input.authorRef, input.authorName, input.text, at, input.issue ?? null, input.project ?? null, input.milestone ?? null, input.replyTo ?? null, input.threadOf ?? null, JSON.stringify(mentions), who.kind === 'person' ? who.personId : null],
      );
      return toChannelMessage((await this.byId(groupId, id)) as DbChannelRow);
    });
  }

  editMessage(groupId: number, id: string, x: { author: number; text: string; now: number }): Promise<ChannelChange> {
    return this.db.tx(async () => {
      if (!(await this.member(groupId, x.author))) return NOT_FOUND;
      const refused = refuseChange(await this.byId(groupId, id), x.author);
      if (refused) return refused;
      await this.db.run('UPDATE gchannel_messages SET text = ?, edited_at = ? WHERE id = ?', [x.text, x.now, id]);
      return { ok: true as const, message: toChannelMessage((await this.byId(groupId, id)) as DbChannelRow) };
    });
  }

  deleteMessage(groupId: number, id: string, x: { author: number; now: number }): Promise<ChannelChange> {
    return this.db.tx(async (): Promise<ChannelChange> => {
      if (!(await this.member(groupId, x.author))) return NOT_FOUND;
      const refused = refuseChange(await this.byId(groupId, id), x.author);
      if (refused) return refused;
      if (await isPinned(this.db, id)) return { ok: false, reason: 'pinned' };
      await this.db.run("UPDATE gchannel_messages SET text = '', mentions_json = '[]', deleted_at = ? WHERE id = ?", [x.now, id]);
      return { ok: true as const, message: toChannelMessage((await this.byId(groupId, id)) as DbChannelRow) };
    });
  }

  async getMessage(groupId: number, id: string): Promise<ChannelMessage | null> {
    const row = (await this.live(groupId)) ? await this.byId(groupId, id) : undefined;
    return row ? toChannelMessage(row) : null;
  }

  /** The row is read and written in one transaction, so an edit or a delete cannot change it in between. */
  setMention(groupId: number, id: string, index: number, patch: MentionPatch): Promise<ChannelMessage | null> {
    return this.db.tx(async () => {
      const row = (await this.live(groupId)) ? await this.byId(groupId, id) : undefined;
      const next = row ? withMentionState(toChannelMessage(row).mentions, index, patch, this.now()) : null;
      if (!next) return null;
      await this.db.run('UPDATE gchannel_messages SET mentions_json = ? WHERE id = ?', [JSON.stringify(next), id]);
      return toChannelMessage((await this.byId(groupId, id)) as DbChannelRow);
    });
  }

  async heldMentions(groupId: number, filter: { sessionId?: string }): Promise<ChannelMessage[]> {
    if (!(await this.live(groupId))) return [];
    const likes = heldLikes(filter.sessionId);
    const rows = await this.db.all<DbChannelRow>(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND ${likes.map(() => 'mentions_json LIKE ?').join(' AND ')} ORDER BY created_at, seq`, [groupId, ...likes]);
    return rows.map(toChannelMessage).filter((m) => holdsHeld(m, filter.sessionId));
  }

  async mentionsSince(groupId: number, f: { sessionId: string; states: MentionState[]; since: number }): Promise<ChannelMessage[]> {
    if (!(await this.live(groupId))) return [];
    const rows = await this.db.all<DbChannelRow>(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND mentions_json LIKE ? ORDER BY created_at, seq`, [groupId, mentionLike(f.sessionId)]);
    return rows.map(toChannelMessage).filter((m) => mentionedSince(m, f));
  }

  async findCopy(copyId: string): Promise<{ groupId: number; message: ChannelMessage } | null> {
    const rows = await this.db.all<DbChannelRowIn>(
      `SELECT ${GCH_COLS}, channel_id FROM gchannel_messages WHERE mentions_json LIKE ? ${LIKE_ESCAPE} AND channel_id IN (SELECT id FROM gchannels WHERE archived_at IS NULL) ORDER BY created_at, seq`,
      [copyLike(copyId)],
    );
    return firstCopy(rows, copyId);
  }

  async purge(olderThan: number): Promise<number> {
    // The cutoff is given three times: for the message's time, for an unpin that started a fresh period (#1515), and for the last unarchive of its channel (#1494).
    const roots = await this.db.run(
      `DELETE FROM gchannel_messages WHERE created_at < ? AND ${NOT_KEPT}
       AND channel_id IN (SELECT id FROM gchannels WHERE archived_at IS NULL AND (unarchived_at IS NULL OR unarchived_at <= ?))`,
      [olderThan, olderThan, olderThan],
    );
    // A reply whose root went with them goes too (#1608).
    return roots + (await this.db.run(orphanReplies('gchannel_messages'), [olderThan]));
  }
}

/** The `GroupChannelsApi` over the pool. */
export function mariaGroupChannels(db: MariaDbConn, scope: () => Promise<string>, now: () => number): GroupChannelsApi {
  const c = new MariaGroupChannels(db, scope, now);
  return {
    get: (g) => c.get(g),
    listFor: (p) => c.listFor(p),
    isMember: (g, p) => c.isMember(g, p),
    joinAgent: (g, s, o, at) => c.joinAgent(g, s, o, at),
    leaveAgent: (g, s, o) => c.leaveAgent(g, s, o),
    agents: (g) => c.agents(g),
    agentHasAccess: (g, s) => c.agentHasAccess(g, s),
    page: (g, r, o) => c.page(g, r, o),
    threadPage: (g, r, root, o) => c.threadPage(g, r, root, o),
    replyCounts: (g, r, roots) => c.replyCounts(g, r, roots),
    post: (g, input) => c.post(g, input),
    editMessage: (g, id, x) => c.editMessage(g, id, x),
    deleteMessage: (g, id, x) => c.deleteMessage(g, id, x),
    getMessage: (g, id) => c.getMessage(g, id),
    setMention: (g, id, index, patch) => c.setMention(g, id, index, patch),
    heldMentions: (g, filter) => c.heldMentions(g, filter),
    mentionsSince: (g, filter) => c.mentionsSince(g, filter),
    findCopy: (copyId) => c.findCopy(copyId),
    purge: (olderThan) => c.purge(olderThan),
  };
}
