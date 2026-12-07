// The pure part of the permanent delete of an archived group channel (#1496), shared by every adapter: neither adapter imports the other. Nothing here touches a database.
// A request is one row of `channel_delete_requests` for the group, with one row of `channel_delete_answers` for each Admin named when it was asked (a snapshot: an Admin made later is not asked, an Admin
// deleted, revoked or taken out of Administrators later no longer counts).
import type { ChannelDeleteAdmin, ChannelDeleteDetail, ChannelDeleteRequest, ChannelDeleteResult, ChannelDeleteState } from './rows.js';

/** A request lapses seven days after it was asked, and deletes nothing. */
export const DELETE_LAPSE_MS = 7 * 86_400_000;

/**
 * What a deleted group is named, in `groups` (whose name is unique and cannot be empty), in the spend rows that kept its name and in the project history. It is not a name a group can have (`^[a-z0-9][a-z0-9-]{0,39}$`),
 * so it never collides with a group made later, and it carries the id, which is never given out again.
 */
export const deletedGroupName = (groupId: number): string => `(deleted group ${groupId})`;

/** The name a group had before it was archived, from the name it is archived under (`<name>-<archiveEpoch>`). */
export const nameBeforeArchive = (archivedName: string, archivedAt: number): string => {
  const suffix = `-${archivedAt}`;
  return archivedName.endsWith(suffix) ? archivedName.slice(0, -suffix.length) : archivedName;
};

export interface DbDeleteRequest {
  group_id: number;
  requested_at: number;
  requested_by_id: number;
  requested_by_name: string;
  expires_at: number;
  state: string;
  ended_at: number | null;
  ended_by_id: number | null;
  ended_by_name: string | null;
  admins_at_start: number;
}

/** One Admin asked, with whether they count now (`counts`: 1 when they are a named Admin, 0 when not) and whether they have approved. */
export interface DbDeleteAnswer {
  person_id: number;
  person_name: string;
  answer: string;
  counts: number;
}

export interface Tally {
  approved: number;
  of: number;
}

/** Who counts toward an open request: the Admins asked who are still named Admins. */
export const counted = (answers: readonly DbDeleteAnswer[]): DbDeleteAnswer[] => answers.filter((a) => Number(a.counts) === 1);

export const tallyOf = (answers: readonly DbDeleteAnswer[]): Tally => {
  const c = counted(answers);
  return { approved: c.filter((a) => a.answer === 'approved').length, of: c.length };
};

/** An open request is done when at least one Admin still counts and every one who counts has approved. */
export const allApproved = (t: Tally): boolean => t.of > 0 && t.approved === t.of;

const asAdmin = (a: DbDeleteAnswer): ChannelDeleteAdmin => ({ id: Number(a.person_id), name: a.person_name });

export function toDeleteRequest(r: DbDeleteRequest, answers: readonly DbDeleteAnswer[]): ChannelDeleteRequest {
  const state = r.state as ChannelDeleteState;
  // While it is open, an Admin who no longer counts is in neither list; an ended request shows everyone who was asked.
  const shown = state === 'open' ? counted(answers) : answers;
  return {
    state, requestedAt: Number(r.requested_at), requestedById: Number(r.requested_by_id), requestedByName: r.requested_by_name, expiresAt: Number(r.expires_at),
    endedAt: r.ended_at == null ? null : Number(r.ended_at), endedById: r.ended_by_id == null ? null : Number(r.ended_by_id), endedByName: r.ended_by_name ?? null,
    adminsAtStart: Number(r.admins_at_start),
    approved: shown.filter((a) => a.answer === 'approved').map(asAdmin), pending: shown.filter((a) => a.answer !== 'approved').map(asAdmin),
  };
}

/** The JSON a notice of a permanent delete keeps: counts and the lapse date, never a name. */
export const deleteDetail = (d: ChannelDeleteDetail): string => JSON.stringify({ approved: d.approved, of: d.of, admins: d.admins, expiresAt: d.expiresAt });

/** The name an archived group's channel had before it was archived, read from the group row as it was before a delete renamed it. */
export const channelNameOf = (g: { name: string; archived_at: number | null }): string => nameBeforeArchive(g.name, Number(g.archived_at));

/** The result of a step, naming the channel as it was before the step ran (a delete renames the group row to its placeholder). */
export const resultOf = (state: ChannelDeleteResult['state'], t: Tally, g: { name: string; archived_at: number | null }): ChannelDeleteResult => ({ state, approved: t.approved, of: t.of, name: channelNameOf(g) });
