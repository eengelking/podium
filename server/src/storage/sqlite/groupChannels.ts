// The group channels on SQLite (#1486, DECISIONS 88): `gchannels` (one row per channel, with the id of its group), `gchannel_messages` and `gchannel_agents`. The
// membership lines of a channel are not stored here: they are read from `group_changes` and merged with the messages by time. Access is worked out from
// `person_groups` and `people.revoked_at` each time a channel is read or written, and an archived channel is not found by anyone.
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { pageSize } from '../peerText.js';
import { chunksOf } from '../batches.js';
import { NOT_KEPT, isPinned, orphanReplies } from './chatPins.js';
import { checkAuthorKind, heldLikes, holdsHeld, mentionLike, mentionsOf, newChannelId, refuseChange, toChannelMessage, toReplyCounts, withMentionState, type DbChannelRow, type DbReplyCount } from '../chatRows.js';
import {
  CHANNEL_LINE_ACTIONS, GCH_COLS, NOT_FOUND, authorOf, copyLike, decodePlace, firstCopy, linesBefore, mentionedSince, mergePage, messagesBefore, threadPlacePage, toGroupChannel, toGroupChannelAgent,
  type DbChannelRowIn, type DbGroupChannel, type DbGroupChannelAgent, type DbLine, type MentionPatch,
} from '../groupChannelRows.js';
import type { ChannelChange, ChannelMessage, ChannelPostInput, ChannelThreadPage, GroupChannel, GroupChannelAgent, GroupChannelPage, GroupChannelsApi, MentionState, ReplyCounts } from '../types.js';

/** A current member of a live channel: a person of the group whose token is not revoked. */
const MEMBER = `SELECT 1 AS x FROM gchannels c JOIN person_groups pg ON pg.group_id = c.id JOIN people p ON p.id = pg.person_id
  WHERE c.id = ? AND c.archived_at IS NULL AND pg.person_id = ? AND p.revoked_at IS NULL`;

/**
 * Makes the channel of a group when the group has two current members or more (a revoked person does not count) and has none yet, or when it is the built-in Administrators group, whose channel always
 * exists (#1493). The channel's id is the group's; its name is the group's now.
 */
export function ensureChannel(db: DatabaseSync, groupId: number, name: string, at: number): void {
  db.prepare(
    `INSERT OR IGNORE INTO gchannels (id, name, created_at) SELECT ?, ?, ?
     WHERE (SELECT COUNT(*) AS n FROM groups b WHERE b.id = ? AND b.built_in = 1) > 0
        OR (SELECT COUNT(*) AS n FROM person_groups c JOIN people cp ON cp.id = c.person_id WHERE c.group_id = ? AND cp.revoked_at IS NULL) >= 2`,
  ).run(groupId, name, at, groupId, groupId);
}

/** A person restored (a new token, a reissued certificate) may be the second current member of a group: makes the channel of each live group of theirs that now has two and none. */
export function ensureChannelsOf(db: DatabaseSync, personId: number, at: number): void {
  const groups = db.prepare('SELECT g.id AS id, g.name AS name FROM person_groups pg JOIN groups g ON g.id = pg.group_id WHERE pg.person_id = ? AND g.archived_at IS NULL ORDER BY g.id').all(personId) as unknown as { id: number; name: string }[];
  for (const g of groups) ensureChannel(db, g.id, g.name, at);
}

export class GroupChannels {
  private readonly stmts = new Map<string, StatementSync>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly scope: () => string,
  ) {}

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  private live(groupId: number): DbGroupChannel | undefined {
    return this.stmt('SELECT id, name, created_at, unarchived_at FROM gchannels WHERE id = ? AND archived_at IS NULL').get(groupId) as unknown as DbGroupChannel | undefined;
  }

  private member(groupId: number, personId: number): boolean {
    return this.stmt(MEMBER).get(groupId, personId) !== undefined;
  }

  private agentAccess(groupId: number, sessionId: string): boolean {
    return (
      this.stmt(
        `SELECT 1 AS x FROM gchannels c JOIN gchannel_agents a ON a.channel_id = c.id JOIN person_groups pg ON pg.group_id = c.id AND pg.person_id = a.owner_id JOIN people p ON p.id = pg.person_id
         WHERE c.id = ? AND c.archived_at IS NULL AND a.session_id = ? AND p.revoked_at IS NULL`,
      ).get(groupId, sessionId) !== undefined
    );
  }

  get(groupId: number): GroupChannel | null {
    const r = this.live(groupId);
    return r ? toGroupChannel(r) : null;
  }

  listFor(personId: number): GroupChannel[] {
    const rows = this.stmt(
      `SELECT c.id AS id, c.name AS name, c.created_at AS created_at, c.unarchived_at AS unarchived_at FROM gchannels c JOIN person_groups pg ON pg.group_id = c.id JOIN people p ON p.id = pg.person_id
       WHERE pg.person_id = ? AND p.revoked_at IS NULL AND c.archived_at IS NULL ORDER BY c.name, c.id`,
    ).all(personId) as unknown as DbGroupChannel[];
    return rows.map(toGroupChannel);
  }

  isMember(groupId: number, personId: number): boolean {
    return this.member(groupId, personId);
  }

  joinAgent(groupId: number, sessionId: string, ownerId: number, now: number): 'joined' | 'already' | 'refused' {
    if (!this.live(groupId) || !this.member(groupId, ownerId)) return 'refused';
    const have = this.stmt('SELECT owner_id FROM gchannel_agents WHERE channel_id = ? AND session_id = ?').get(groupId, sessionId) as { owner_id: number } | undefined;
    if (have) return Number(have.owner_id) === ownerId ? 'already' : 'refused';
    this.stmt('INSERT INTO gchannel_agents (channel_id, session_id, owner_id, added_at) VALUES (?, ?, ?, ?)').run(groupId, sessionId, ownerId, now);
    return 'joined';
  }

  leaveAgent(groupId: number, sessionId: string, ownerId: number): boolean {
    return Number(this.stmt('DELETE FROM gchannel_agents WHERE channel_id = ? AND session_id = ? AND owner_id = ?').run(groupId, sessionId, ownerId).changes) > 0;
  }

  agents(groupId: number): GroupChannelAgent[] {
    if (!this.live(groupId)) return [];
    const rows = this.stmt(
      `SELECT a.session_id AS session_id, a.owner_id AS owner_id, a.added_at AS added_at,
         CASE WHEN EXISTS (SELECT 1 FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = a.channel_id AND pg.person_id = a.owner_id AND p.revoked_at IS NULL) THEN 1 ELSE 0 END AS active
       FROM gchannel_agents a WHERE a.channel_id = ? ORDER BY a.added_at, a.session_id`,
    ).all(groupId) as unknown as DbGroupChannelAgent[];
    return rows.map(toGroupChannelAgent);
  }

  agentHasAccess(groupId: number, sessionId: string): boolean {
    return this.agentAccess(groupId, sessionId);
  }

  page(groupId: number, reader: number | 'admin', opts: { before?: string | null; limit: number }): GroupChannelPage | null {
    if (!this.live(groupId) || (reader !== 'admin' && !this.member(groupId, reader))) return null;
    const cursor = opts.before === undefined || opts.before === null ? null : decodePlace(opts.before);
    const limit = pageSize(opts.limit);
    const mb = messagesBefore(cursor);
    const lb = linesBefore(cursor);
    const messages = this.stmt(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND thread_of IS NULL AND ${mb.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`).all(groupId, ...mb.args, limit + 1) as unknown as DbChannelRow[];
    const actions = CHANNEL_LINE_ACTIONS.map((a) => `'${a}'`).join(', ');
    const lines = this.stmt(
      `SELECT id, t, action, person_id, (SELECT p.name FROM people p WHERE p.id = group_changes.person_id) AS person_name, group_name, by_id, by_name FROM group_changes
       WHERE group_id = ? AND action IN (${actions}) AND ${lb.sql} ORDER BY t DESC, id DESC LIMIT ?`,
    ).all(groupId, ...lb.args, limit + 1) as unknown as DbLine[];
    return mergePage(messages, lines, limit, (r) => ({ kind: 'message', message: toChannelMessage(r) }));
  }

  threadPage(groupId: number, reader: number | 'admin', root: string, opts: { before?: string | null; limit: number }): ChannelThreadPage | null {
    if (!this.live(groupId) || (reader !== 'admin' && !this.member(groupId, reader))) return null;
    const cursor = opts.before === undefined || opts.before === null ? null : decodePlace(opts.before);
    const limit = pageSize(opts.limit);
    const mb = messagesBefore(cursor);
    const rows = this.stmt(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND thread_of = ? AND ${mb.sql} ORDER BY created_at DESC, seq DESC LIMIT ?`).all(groupId, root, ...mb.args, limit + 1) as unknown as DbChannelRow[];
    const total = Number((this.stmt('SELECT COUNT(*) AS n FROM gchannel_messages WHERE channel_id = ? AND thread_of = ?').get(groupId, root) as { n: number }).n);
    return threadPlacePage(rows, limit, total);
  }

  replyCounts(groupId: number, reader: number | 'admin', roots: readonly string[]): ReplyCounts | null {
    if (!this.live(groupId) || (reader !== 'admin' && !this.member(groupId, reader))) return null;
    const rows: DbReplyCount[] = [];
    for (const part of chunksOf([...new Set(roots)])) {
      // order-insensitive: `toReplyCounts` puts the rows into a map by root.
      rows.push(...(this.stmt(`SELECT thread_of, COUNT(*) AS n, MAX(created_at) AS last FROM gchannel_messages WHERE channel_id = ? AND thread_of IN (${part.map(() => '?').join(', ')}) GROUP BY thread_of ORDER BY thread_of`).all(groupId, ...part) as unknown as DbReplyCount[]));
    }
    return toReplyCounts(rows);
  }

  private byId(groupId: number, id: string): DbChannelRow | undefined {
    return this.stmt(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE id = ? AND channel_id = ?`).get(id, groupId) as unknown as DbChannelRow | undefined;
  }

  post(groupId: number, input: ChannelPostInput, at: number): ChannelMessage | null {
    const kind = checkAuthorKind(input.authorKind);
    const mentions = mentionsOf(input, at);
    if (!this.live(groupId)) return null;
    const who = authorOf(input);
    if (who.kind === 'none' || (who.kind === 'person' ? !this.member(groupId, who.personId) : !this.agentAccess(groupId, who.sessionId))) return null;
    const id = newChannelId('gch', this.scope());
    this.stmt(
      `INSERT INTO gchannel_messages (id, channel_id, author_kind, author_ref, author_name, text, created_at, issue, project, milestone, reply_to, thread_of, mentions_json, author_id, seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM gchannel_messages))`,
    ).run(id, groupId, kind, input.authorRef, input.authorName, input.text, at, input.issue ?? null, input.project ?? null, input.milestone ?? null, input.replyTo ?? null, input.threadOf ?? null, JSON.stringify(mentions), who.kind === 'person' ? who.personId : null);
    return toChannelMessage(this.byId(groupId, id) as DbChannelRow);
  }

  editMessage(groupId: number, id: string, x: { author: number; text: string; now: number }): ChannelChange {
    if (!this.member(groupId, x.author)) return NOT_FOUND;
    const refused = refuseChange(this.byId(groupId, id), x.author);
    if (refused) return refused;
    this.stmt('UPDATE gchannel_messages SET text = ?, edited_at = ? WHERE id = ?').run(x.text, x.now, id);
    return { ok: true, message: toChannelMessage(this.byId(groupId, id) as DbChannelRow) };
  }

  deleteMessage(groupId: number, id: string, x: { author: number; now: number }): ChannelChange {
    if (!this.member(groupId, x.author)) return NOT_FOUND;
    const refused = refuseChange(this.byId(groupId, id), x.author);
    if (refused) return refused;
    if (isPinned(this.db, id)) return { ok: false, reason: 'pinned' };
    this.stmt("UPDATE gchannel_messages SET text = '', mentions_json = '[]', deleted_at = ? WHERE id = ?").run(x.now, id);
    return { ok: true, message: toChannelMessage(this.byId(groupId, id) as DbChannelRow) };
  }

  getMessage(groupId: number, id: string): ChannelMessage | null {
    const row = this.live(groupId) ? this.byId(groupId, id) : undefined;
    return row ? toChannelMessage(row) : null;
  }

  /** The row is read and written inside one step of the lock, so an edit or a delete cannot change it in between. */
  setMention(groupId: number, id: string, index: number, patch: MentionPatch, at: number): ChannelMessage | null {
    const row = this.live(groupId) ? this.byId(groupId, id) : undefined;
    const next = row ? withMentionState(toChannelMessage(row).mentions, index, patch, at) : null;
    if (!next) return null;
    this.stmt('UPDATE gchannel_messages SET mentions_json = ? WHERE id = ?').run(JSON.stringify(next), id);
    return toChannelMessage(this.byId(groupId, id) as DbChannelRow);
  }

  heldMentions(groupId: number, filter: { sessionId?: string }): ChannelMessage[] {
    if (!this.live(groupId)) return [];
    const likes = heldLikes(filter.sessionId);
    const rows = this.stmt(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND ${likes.map(() => 'mentions_json LIKE ?').join(' AND ')} ORDER BY created_at, seq`).all(groupId, ...likes) as unknown as DbChannelRow[];
    return rows.map(toChannelMessage).filter((m) => holdsHeld(m, filter.sessionId));
  }

  mentionsSince(groupId: number, f: { sessionId: string; states: MentionState[]; since: number }): ChannelMessage[] {
    if (!this.live(groupId)) return [];
    const rows = this.stmt(`SELECT ${GCH_COLS} FROM gchannel_messages WHERE channel_id = ? AND mentions_json LIKE ? ORDER BY created_at, seq`).all(groupId, mentionLike(f.sessionId)) as unknown as DbChannelRow[];
    return rows.map(toChannelMessage).filter((m) => mentionedSince(m, f));
  }

  findCopy(copyId: string): { groupId: number; message: ChannelMessage } | null {
    const rows = this.stmt(
      `SELECT ${GCH_COLS}, channel_id FROM gchannel_messages WHERE mentions_json LIKE ? ESCAPE '\\' AND channel_id IN (SELECT id FROM gchannels WHERE archived_at IS NULL) ORDER BY created_at, seq`,
    ).all(copyLike(copyId)) as unknown as DbChannelRowIn[];
    return firstCopy(rows, copyId);
  }

  purge(olderThan: number): number {
    // The cutoff is given three times: for the message's time, for an unpin that started a fresh period (#1515), and for the last unarchive of its channel (#1494).
    const roots = Number(
      this.stmt(
        `DELETE FROM gchannel_messages WHERE created_at < ? AND ${NOT_KEPT}
         AND channel_id IN (SELECT id FROM gchannels WHERE archived_at IS NULL AND (unarchived_at IS NULL OR unarchived_at <= ?))`,
      ).run(olderThan, olderThan, olderThan).changes,
    );
    // A reply whose root went with them goes too (#1608).
    return roots + Number(this.stmt(orphanReplies('gchannel_messages')).run(olderThan).changes);
  }
}

/** The `GroupChannelsApi` over the connection, each call one step under the lock. */
export function groupChannelsApi(channels: GroupChannels, step: <T>(fn: () => T) => Promise<T>, now: () => number): GroupChannelsApi {
  return {
    get: (g) => step(() => channels.get(g)),
    listFor: (p) => step(() => channels.listFor(p)),
    isMember: (g, p) => step(() => channels.isMember(g, p)),
    joinAgent: (g, s, o, at) => step(() => channels.joinAgent(g, s, o, at)),
    leaveAgent: (g, s, o) => step(() => channels.leaveAgent(g, s, o)),
    agents: (g) => step(() => channels.agents(g)),
    agentHasAccess: (g, s) => step(() => channels.agentHasAccess(g, s)),
    page: (g, r, o) => step(() => channels.page(g, r, o)),
    threadPage: (g, r, root, o) => step(() => channels.threadPage(g, r, root, o)),
    replyCounts: (g, r, roots) => step(() => channels.replyCounts(g, r, roots)),
    post: (g, input) => step(() => channels.post(g, input, now())),
    editMessage: (g, id, x) => step(() => channels.editMessage(g, id, x)),
    deleteMessage: (g, id, x) => step(() => channels.deleteMessage(g, id, x)),
    getMessage: (g, id) => step(() => channels.getMessage(g, id)),
    setMention: (g, id, index, patch) => step(() => channels.setMention(g, id, index, patch, now())),
    heldMentions: (g, filter) => step(() => channels.heldMentions(g, filter)),
    mentionsSince: (g, filter) => step(() => channels.mentionsSince(g, filter)),
    findCopy: (copyId) => step(() => channels.findCopy(copyId)),
    purge: (olderThan) => step(() => channels.purge(olderThan)),
  };
}
