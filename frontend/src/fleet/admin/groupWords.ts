// The counts and sentences of Admin's group pages (#1390), in one place so a button, a dialog and a status line say the same.
export const plural = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;
export const peopleWord = (k: number): string => plural(k, "person", "people");
export const groupsWord = (k: number): string => (k ? plural(k, "group", "groups") : "No group");

/** The line under a group's name in a search-to-pick. */
export function groupPickLine(g: { builtIn: boolean; memberCount: number }): string {
  if (g.builtIn) return "Can open Admin with their own token";
  return g.memberCount ? peopleWord(g.memberCount) : "No one";
}

/** What deleting a group does to its people: how many leave, and how many are then in no group. */
export function deleteWords(members: number, onlyThis: number): { words: string; after: string } {
  if (!members) return { words: "No one is in it.", after: "" };
  const words = `${peopleWord(members)} ${members === 1 ? "leaves" : "leave"} it.`;
  if (!onlyThis) return { words, after: `${members === 1 ? "They stay in their" : "All stay in their"} other groups.` };
  if (onlyThis === members) return { words: `${words} ${members === 1 ? "They are" : "All are"} then in no group.`, after: "" };
  return { words: `${words} ${onlyThis} ${onlyThis === 1 ? "is" : "are"} then in no group.`, after: "The others stay in their other groups." };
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
