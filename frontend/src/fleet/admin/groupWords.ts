// The counts and sentences of Admin's group pages (#1390), in one place so a button, a dialog and a status line say the same.
export const plural = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;
export const peopleWord = (k: number): string => plural(k, "person", "people");
export const groupsWord = (k: number): string => (k ? plural(k, "group", "groups") : "No group");

/** The line under a group's name in a search-to-pick. */
export function groupPickLine(g: { builtIn: boolean; memberCount: number }): string {
  if (g.builtIn) return "Can open Admin with their own token";
  return g.memberCount ? peopleWord(g.memberCount) : "No one";
}

/**
 * What deleting a group does (#1433, mockup/podium-memory-notices.html "Groups"): it archives the group and its people stay in it. While it is archived it gives them no access to its projects, so
 * some of them may be in no group. A group with no channel can be unarchived from Archived channels too.
 */
export function deleteWords(members: number, onlyThis: number, hasChannel = true): { words: string; after: string } {
  if (!members) return { words: "No one is in it.", after: "" };
  const words = `Deleting it archives it. Its ${peopleWord(members)} ${members === 1 ? "stays" : "stay"} in it.`;
  const none = onlyThis === 0 ? "" : onlyThis === members ? `, and ${members === 1 ? "they are" : "all of them are"} in no group` : `, and ${onlyThis} of them ${onlyThis === 1 ? "is" : "are"} in no group`;
  const unarchive = hasChannel ? "" : " It has no channel, and it can still be unarchived from Archived channels.";
  return { words, after: `While it is archived it gives them no access to its projects${none}.${unarchive} The archive is one entry in the Admin log.` };
}

/** How many whole chips fit in one row of `room` pixels, and the words of the button that stands for the rest (null when all fit). */
export function fitRow(widths: number[], room: number, moreWidth: number, gap = 4): { chips: number; more: string | null } {
  const n = widths.length;
  // A row that has no width has not been laid out, so there is nothing to fit to.
  if (room <= 0 || widths.reduce((a, w) => a + w + gap, -gap) <= room + 0.5) return { chips: n, more: null };
  let used = moreWidth;
  let k = 0;
  while (k < n - 1 && used + gap + widths[k]! <= room + 0.5) used += gap + widths[k++]!;
  if (n === 1) return { chips: 1, more: null };
  if (k) return { chips: k, more: `+${n - k} more` };
  // Not even the first fits beside the button. Only a name too long for the row itself is cut.
  if (widths[0]! > room) return { chips: 1, more: `+${n - 1} more` };
  return { chips: 0, more: `${n} groups` };
}

/** The second line of a group's cell: what its channel is (#1487). A channel is kept once it exists, even down to one person or none; a group has none before it has two. */
export function channelWords(g: { builtIn: boolean; hasChannel: boolean; memberCount: number }): string {
  if (!g.hasChannel) return "No channel yet, it starts at two people";
  if (g.builtIn) return "Channel always on, cannot be archived or renamed";
  return g.memberCount === 0 ? "Private channel, no one in it" : "Private channel of the same name";
}
