// A group's name follows the channel naming format (#1504, DECISIONS 88 rule 2): the folded name is `^[a-z0-9][a-z0-9-]{0,39}$`, `general` and `group` are reserved, and groups and public channels
// share one list of names. These are the pure rules every adapter uses, so the three cannot read them three ways: the check a new or renamed group passes, and the plan the upgrade follows to convert
// the names that exist. Nothing here reads a database.
import { CHANNEL_NAME, GENERAL_CHANNEL, channelKey } from './chatRows.js';
import { ADMINISTRATORS_GROUP, PeopleError, nameKey } from './rows.js';

/** Words no group may be named, as for a public channel: General is built in, and `group` is the thread name of a person's group. */
const RESERVED: readonly string[] = [GENERAL_CHANNEL, 'group'];

/** The format in words, for a form to show beside the field. */
export const GROUP_NAME_FORMAT = 'A group name is 1 to 40 lowercase letters, digits or hyphens, and starts with a letter or digit.';

/** The longest a group's name is. */
const GROUP_NAME_MAX = 40;

export type GroupNameCheck = { ok: true; name: string } | { ok: false; code: 'invalid'; message: string };

/** Folds a name to lowercase and checks it as a public channel's name is checked. The reason of a refusal is a sentence a form can show. */
export function checkGroupName(raw: unknown): GroupNameCheck {
  const name = channelKey(typeof raw === 'string' ? raw : '');
  if (RESERVED.includes(name)) return { ok: false, code: 'invalid', message: `"${name}" is reserved. ${GROUP_NAME_FORMAT}` };
  if (!CHANNEL_NAME.test(name)) return { ok: false, code: 'invalid', message: GROUP_NAME_FORMAT };
  return { ok: true, name };
}

/** What an existing name becomes at upgrade: lowercase, spaces to hyphens, any other character dropped, cut to 40, and no hyphen at either end (a name starts with a letter or digit). May be empty. */
export function convertGroupName(old: string): string {
  const kept = String(old).toLowerCase().replace(/ /g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+/, '').slice(0, GROUP_NAME_MAX);
  return trimEndHyphens(kept);
}

/** `s` without the hyphens at its end. A loop, because a pattern for it backtracks over a long run of hyphens. */
function trimEndHyphens(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '-') end--;
  return s.slice(0, end);
}

export interface GroupToConvert {
  id: number;
  name: string;
  builtIn: boolean;
}

export interface GroupRename {
  id: number;
  from: string;
  to: string;
}

/**
 * The renames the upgrade makes, in group id order. `channels` are the public channels' names. The built-in group is named first, so it takes `administrators` unless a public channel already has it. A group whose name already
 * fits and is free keeps it, so a group that is converted into the same name does not take it from it. A name that clashes (with a channel, a reserved word or another group) takes a numeric suffix, `-2` and up, and the
 * name is cut so that the whole stays within 40. A name with nothing left after the conversion becomes `group-2` or higher. A group that needs no change is not in the result.
 */
export function planGroupRenames(groups: readonly GroupToConvert[], channels: readonly string[]): GroupRename[] {
  const taken = new Set<string>([...RESERVED, ...channels.map(channelKey)]);
  const ordered = [...groups].sort((a, b) => a.id - b.id);
  const target = new Map<number, string>();
  const claim = (id: number, name: string): void => {
    target.set(id, name);
    taken.add(name);
  };
  const free = (base: string): string => {
    if (base && !taken.has(base)) return base;
    for (let n = 2; ; n++) {
      const suffix = `-${n}`;
      const name = `${trimEndHyphens((base || 'group').slice(0, GROUP_NAME_MAX - suffix.length))}${suffix}`;
      if (!taken.has(name)) return name;
    }
  };
  for (const g of ordered.filter((x) => x.builtIn)) claim(g.id, free(ADMINISTRATORS_GROUP));
  // A name that fits already, and is free, is kept before any other is converted.
  for (const g of ordered) {
    if (!target.has(g.id) && !g.builtIn && CHANNEL_NAME.test(g.name) && !taken.has(g.name)) claim(g.id, g.name);
  }
  for (const g of ordered) {
    if (!target.has(g.id)) claim(g.id, free(convertGroupName(g.name)));
  }
  return ordered.flatMap((g) => (target.get(g.id) === g.name ? [] : [{ id: g.id, from: g.name, to: target.get(g.id) as string }]));
}

/** The folded name `raw` stands for, or a thrown `PeopleError` (`invalid`) whose message is the reason a form can show. Every adapter's `createGroup` and `renameGroup` start with it. */
export function groupNameOf(raw: unknown): string {
  const checked = checkGroupName(raw);
  if (!checked.ok) throw new PeopleError(checked.code, checked.message);
  return checked.name;
}

/** The Admin log's kind for a group the upgrade renamed, and who the log names as the one who did it. */
export const GROUP_RENAMED_KIND = 'group_renamed';
export const UPGRADE_ACTOR = 'Podium upgrade';

/** The Admin log's words for one rename, at most 300 characters (the column keeps that many). */
export const renameLogDetail = (r: GroupRename): string => `Renamed the group ${r.from} to ${r.to}, so it follows the channel naming format`.slice(0, 300);

/**
 * True when the database has nothing to tell anyone: no person and no group but the built-in one. A server made new has this when the upgrade step runs (the built-in group is made by an earlier step), and its built-in
 * group's name is then converted without a record, because nobody was ever shown the old name.
 */
export const isNewServer = (groupCount: number, personCount: number): boolean => groupCount <= 1 && personCount === 0;

/**
 * The group a daily row's kept name belongs to (#1505), for the upgrade that gives those rows a group id: the group whose name is the same without case, and when none is, the group the upgrade to the
 * channel format renamed from that name (`renames`: the newest by `seq` wins, whatever order they are given in). 0 for no match, and for an empty name, so the row keeps its text and no group. Every adapter's step calls this, so the three read a name one way.
 */
export function groupIdForName(name: string, groups: readonly { id: number; nameLower: string }[], renames: readonly { seq: number; groupId: number; oldName: string }[]): number {
  const key = nameKey(name);
  if (key === '') return 0;
  const now = groups.find((g) => g.nameLower === key);
  if (now) return now.id;
  const before = renames.filter((r) => nameKey(r.oldName) === key).sort((a, b) => b.seq - a.seq)[0];
  return before && groups.some((g) => g.id === before.groupId) ? before.groupId : 0;
}
