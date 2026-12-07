// The permanent delete of an archived group channel (#1496, DECISIONS 88): the logic the Admin routes and the hourly retention share, so the router stays thin. The store decides who is told, in the step that makes each
// change (every named Admin but the one acting, everyone at a lapse); this holds the Admin log lines, which name who and when and never a message, and the calls that tell open consoles and reporters to read again.
import type { ChannelDeleteResult } from '../storage/rows.js';
import type { PeopleStoreApi, Storage } from '../storage/types.js';

/** One Admin log line. `actor` undefined means the Admin at the request; `Podium` is the server. */
export type DeleteLog = (kind: string, detail: string, fields?: { group_id: number }, actor?: string | null) => Promise<void>;

export interface ChannelDeleteDeps {
  storage: Pick<Storage, 'tx'>;
  people: PeopleStoreApi;
  now: () => number;
  /** Called once a step has committed: open consoles read the groups and the notices again, and a reporter reads what the brain lets a person see (a delete removes project assignments). */
  changed: (deleted: boolean) => void;
}

/** The name the server gave the lapse of a request: not an Admin. */
export const SERVER_ACTOR = 'Podium';

const nameOf = async (d: ChannelDeleteDeps, id: number): Promise<string> => (await d.people.getGroup(id))?.name ?? `group ${id}`;

/** Ends every request whose seven days have passed, tells every Admin (the store), and logs each lapse as the server. Resolves with the groups. */
export async function expireDue(d: ChannelDeleteDeps, log: DeleteLog): Promise<number[]> {
  const names = new Map<number, string>();
  const ids = await d.storage.tx(async () => {
    const gone = await d.people.expireChannelDeletes(d.now());
    for (const id of gone) names.set(id, await nameOf(d, id));
    return gone;
  });
  if (!ids.length) return ids;
  d.changed(false);
  for (const id of ids) await log('channel_delete_expired', `The request to delete the channel ${names.get(id)} lapsed after 7 days with no answer`, { group_id: id }, SERVER_ACTOR);
  return ids;
}

/** The Admin log lines of an answer or a request that ran the delete. */
async function logDeleted(log: DeleteLog, id: number, name: string, r: ChannelDeleteResult, soleAdmin: boolean): Promise<void> {
  const why = soleAdmin ? 'no other Admin existed' : `${r.of === 1 ? 'the only Admin asked' : `all ${r.of} Admins`} approved`;
  await log('channel_deleted', `Permanently deleted the channel ${name} (${why})`, { group_id: id });
}

/** An Admin asks to delete an archived channel for good; asking is their approval, and the only Admin's is enough. */
export async function requestDelete(d: ChannelDeleteDeps, log: DeleteLog, groupId: number, personId: number): Promise<ChannelDeleteResult> {
  await expireDue(d, log);
  let name = '';
  const r = await d.storage.tx(async () => {
    name = await nameOf(d, groupId);
    return d.people.requestChannelDelete(groupId, personId, d.now());
  });
  d.changed(r.state === 'deleted');
  await log('channel_delete_requested', `Asked to permanently delete the channel ${name}`, { group_id: groupId });
  if (r.state === 'deleted') await logDeleted(log, groupId, name, r, true);
  return r;
}

/** An Admin's answer. A request past its seven days reports `expired` and answers nothing. */
export async function answerDelete(d: ChannelDeleteDeps, log: DeleteLog, groupId: number, personId: number, answer: 'approve' | 'refuse'): Promise<ChannelDeleteResult> {
  let name = '';
  const r = await d.storage.tx(async () => {
    name = await nameOf(d, groupId);
    return d.people.answerChannelDelete(groupId, personId, answer, d.now());
  });
  d.changed(r.state === 'deleted');
  if (r.state === 'expired') await log('channel_delete_expired', `The request to delete the channel ${name} lapsed after 7 days with no answer`, { group_id: groupId }, SERVER_ACTOR);
  else if (answer === 'refuse') await log('channel_delete_refused', `Refused to delete the channel ${name}; the request ended`, { group_id: groupId });
  else {
    await log('channel_delete_approved', `Approved deleting the channel ${name} (${r.approved} of ${r.of} Admins)`, { group_id: groupId });
    if (r.state === 'deleted') await logDeleted(log, groupId, name, r, false);
  }
  return r;
}

/** The Admin who asked takes the request back. Nobody is told; the Admin log records it. */
export async function cancelDelete(d: ChannelDeleteDeps, log: DeleteLog, groupId: number, personId: number): Promise<void> {
  let name = '';
  await d.storage.tx(async () => {
    name = await nameOf(d, groupId);
    await d.people.cancelChannelDelete(groupId, personId);
  });
  d.changed(false);
  await log('channel_delete_cancelled', `Took back the request to delete the channel ${name}`, { group_id: groupId });
}
