// `[[name]]` links of the memory files a sync wrote or uploaded, turned into `related` edges (#1409, SPEC 13.5 "Links between memories"). The engine only extracts the names (`SyncSummary.links`); this resolves each name to a
// memory of this folder's mirror, by the normalized name of the file's own record, and only when exactly one memory of the folder has it. A name that matches none or several is kept as text and makes no edge, and a memory
// never links to itself. The memories of the mirror are the owner's personal ones (a project memory is never in a memory folder), so every id found here is one the save route accepts as a link. The calls are the save route's
// (`podium_brain_save`'s `links`), made by `syncSession.ts`; nothing here talks to Podium.
import { syncNormalizedName } from '../../core/brainSync.ts';
import type { SyncSummary, MemoryFormat, SyncFs, SyncStateStore } from '../../core/brainSyncEngineTypes.ts';

/** The most memories one save links to (the server's own cap). */
export const LINKS_PER_SAVE = 10;

/** One memory's links to make: the version it is at now (the state file's base, the one just synced) and the memories it relates to. */
export interface LinkEdit {
  memoryId: string;
  version: string;
  to: string[];
}

export interface LinkSource {
  folderId: string;
  root: string;
  format: MemoryFormat;
  fs: Pick<SyncFs, 'read'>;
  state: Pick<SyncStateStore, 'read'>;
}

/** The ids a name resolves to in a folder: every memory of the mirror whose normalized name it is. */
export type NamesIndex = Map<string, string[]>;

/** What each mirrored memory is called, read from its file: the normalized name, and the memory ids that hold it. A file that cannot be read or parsed has no name here, so it is never a target. */
export async function namesOf(src: LinkSource, entries: { memoryId: string; fileName: string }[]): Promise<NamesIndex> {
  const index: NamesIndex = new Map();
  for (const e of entries) {
    const text = await src.fs.read(`${src.root.endsWith('/') ? src.root : `${src.root}/`}${e.fileName}`);
    if (text === null) continue;
    const parsed = src.format.parse(e.fileName, text);
    if (!parsed.ok) continue;
    const name = syncNormalizedName(parsed.main.name);
    if (name === '') continue;
    index.set(name, [...(index.get(name) ?? []), e.memoryId]);
  }
  return index;
}

/** The memory a `[[name]]` is, or null: exactly one memory has the name, and it is not the one that holds the link. */
export function resolveName(index: NamesIndex, from: string, name: string): string | null {
  const ids = index.get(syncNormalizedName(name));
  return ids?.length === 1 && ids[0] !== from ? ids[0]! : null;
}

/**
 * The edits a sync's links make: for each memory that is in the folder's state (its version is the state's base), the memories its names resolve to, once each and at most `LINKS_PER_SAVE`. A memory with no
 * resolved name makes no edit.
 */
export async function linkEdits(src: LinkSource, links: SyncSummary['links']): Promise<LinkEdit[]> {
  if (links.length === 0) return [];
  const entries = (await src.state.read(src.folderId))?.entries ?? [];
  const index = await namesOf(src, entries);
  const baseOf = new Map(entries.map((e) => [e.memoryId, e.baseVersion]));
  const out: LinkEdit[] = [];
  for (const l of links) {
    const version = baseOf.get(l.memoryId);
    if (version === undefined) continue;
    const to = [...new Set(l.names.map((n) => resolveName(index, l.memoryId, n)).filter((id): id is string => id !== null))].slice(0, LINKS_PER_SAVE);
    if (to.length > 0) out.push({ memoryId: l.memoryId, version, to });
  }
  return out;
}
