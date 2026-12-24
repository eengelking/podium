// What a memory's version changed, in the words of the board's History (#1675, mockup/podium-align-my-memories.html section 17): computed from the version and its parent, never stored, and never holding the text itself.
import type { BrainActorKind, VersionRow } from '../storage/brainRows.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The board's short day, in UTC ("Dec 18"). */
const dayOf = (t: number): string => `${MONTHS[new Date(t).getUTCMonth()]} ${new Date(t).getUTCDate()}`;

/** A change of the text alone, by who wrote it, in the board's words (mockup/podium-align-my-memories.html: History, and Review's Approve edit). An approved request has no words of its own on the board yet. */
const TEXT_EDIT: Record<BrainActorKind, string> = { agent: 'Edited by an agent', review: 'Edited by the review, approved by you', person: 'Edited in the console', request: 'Edited in the console' };

/** What the version changed over its parent, as phrases; the first starts with a capital, as the board's labels do. Empty when nothing but the text, or nothing at all, changed. */
function changes(v: VersionRow, parent: VersionRow): string[] {
  const now = v.content;
  const was = parent.content;
  const out: string[] = [];
  const added = now.tags.filter((t) => !was.tags.includes(t));
  const removed = was.tags.filter((t) => !now.tags.includes(t));
  if (added.length > 0 || removed.length > 0) out.push(`Tags ${[added.length > 0 ? `added ${added.join(', ')}` : '', removed.length > 0 ? `removed ${removed.join(', ')}` : ''].filter(Boolean).join(', ')}`);
  if (now.name !== was.name) out.push('Title changed');
  if (now.description !== was.description) out.push('Description changed');
  if (now.type !== was.type) out.push('Type changed');
  const before = new Map(was.resources.map((r) => [r.name, r]));
  const after = new Map(now.resources.map((r) => [r.name, r]));
  for (const r of now.resources) {
    const old = before.get(r.name);
    if (!old) out.push(`Resource ${r.name} added`);
    else if (old.description !== r.description || old.content !== r.content) out.push(`Resource ${r.name} changed`);
  }
  for (const r of was.resources) if (!after.has(r.name)) out.push(`Resource ${r.name} deleted`);
  if (now.body !== was.body) out.push('Text changed');
  return out;
}

/**
 * One label for each version of a memory, by version id. The first version is "First version"; a merge of two sides is "Merged automatically"; a version whose content is that of an earlier version that is not its parent is
 * "Restored the version from <day>". Otherwise the changes over its parent, such as "Tags added errors" or "Description changed, text changed"; a change of the text alone is "Edited by an agent", "Edited by the review,
 * approved by you" (a review's edit, which only the memory's owner approves and only the owner reads, #1157) or "Edited in the console", by who wrote it, as the board words it.
 */
export function versionLabels(versions: readonly VersionRow[]): Map<string, string> {
  const byId = new Map(versions.map((v) => [v.id, v]));
  const oldest = [...versions].sort((a, b) => a.t - b.t);
  const out = new Map<string, string>();
  for (const v of versions) {
    const parent = v.parentId === null ? undefined : byId.get(v.parentId);
    if (!parent) {
      out.set(v.id, 'First version');
      continue;
    }
    if (v.parent2Id !== null) {
      out.set(v.id, 'Merged automatically');
      continue;
    }
    const restored = oldest.find((w) => w.id !== v.id && w.id !== parent.id && w.t < v.t && w.hash === v.hash);
    if (restored) {
      out.set(v.id, `Restored the version from ${dayOf(restored.t)}`);
      continue;
    }
    const did = changes(v, parent);
    const textOnly = did.length === 0 || (did.length === 1 && did[0] === 'Text changed');
    out.set(v.id, textOnly ? TEXT_EDIT[v.authorKind] : did.map((d, i) => (i === 0 ? d : d.charAt(0).toLowerCase() + d.slice(1))).join(', '));
  }
  return out;
}
