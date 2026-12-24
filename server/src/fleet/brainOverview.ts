// What the Overview of My memories shows beyond the counts of its menu (#1673, mockup/podium-align-my-memories.html sections 6, 7 and 18): what waits on the person, what changed since they last looked, how their memories were
// used, and which of them might be stale or wrong. Everything here is the signed-in person's own view of what they may read (`reader`), counts and names only: no text of a memory, and no other person's content. An Admin who
// reads as a member of a project is on the Admin log through `logged`, as the list is (DECISIONS 82). Every figure is read through the store's own methods, so no adapter has a query of its own for it except the three reads
// the Overview added (`recordVisit`, `usesOfOwner`, `votesOnOwner`).
import { allListed, hasDownVote } from './brainListView.js';
import { BrainOfferService } from './brainOffers.js';
import { BrainReviewService } from './brainReview.js';
import { consoleActorOf, type BrainRequests } from './brainRequests.js';
import type { PeerDeps } from './peerRoutes.js';
import type { AuditedBrain } from '../brain/memoryLog.js';
import { DAY_MS, type ListedMemory } from '../storage/brainRows.js';
import { dayOf } from '../storage/brainWeight.js';

/** How many days the usage chart covers, today included. */
const USAGE_DAYS = 30;
/** The most rows "What changed" lists. */
const CHANGED_ROWS = 6;
/** A memory nobody confirmed for longer than this is "not checked" (the board's "Not checked in 90 days"). */
const STALE_DAYS = 90;
/** How many memories' vote histories are read at once. */
const AT_ONCE = 25;

/** What waits on the person: the six tiles of "Needs you" and their sum, which the menu's Overview shows. */
interface OverviewNeeds {
  /** Open requests to change a project memory, of the projects the person maintains. */
  requests: number;
  /** Offers waiting in the person's Inbox. */
  offers: number;
  /** Open conflicts of the person's own memories. */
  conflicts: number;
  /** First syncs waiting to be looked at (a folder each). */
  imports: number;
  /** Syncs stopped before deleting many memories (a folder each). */
  paused: number;
  /** Review proposals that wait (open and out of date). */
  review: number;
  total: number;
}

interface OverviewChangedRow {
  id: string;
  name: string;
  kind: 'personal' | 'project';
  /** The project, and null for a Global memory. */
  projectId: number | null;
  /** The current version, which the version dialog opens in diff mode against the one before. */
  version: string | null;
  changedAt: number;
  /** Who wrote the change, as the store kept the name then. */
  by: string;
  /** `person`, `agent`, `request` (an approved request) or `review`. */
  byKind: string;
  /** The person's own memory or change: they wrote it themselves. */
  byYou: boolean;
}

interface OverviewHealthRow {
  /** The project, and null for Global. */
  id: number | null;
  name: string;
  memories: number;
  /** Not checked in 90 days, or never. */
  stale: number;
  /** At least one down vote. */
  down: number;
  /** No agent has opened the text. */
  never: number;
  flagged: number;
}

/** The dashboard's figures (`?dashboard=1`), which come with the visit they are counted since. */
export interface OverviewDashboard {
  /** The end of the person's visit before this one (a time in ms), null for a first visit. The one the person is shown: "since your last visit" and the list's quick filter read it. */
  lastVisit: number | null;
  since: {
    /** Memories the person reads that changed after the last visit, by anyone; the list's "Changed since your last visit" holds the same ones. 0 for a first visit. */
    changed: number;
    /** Uses on the days after the last visit's day, and votes on the person's own memories since it. */
    uses: number;
    votes: { up: number; down: number };
    /** Up to six, newest first. */
    rows: OverviewChangedRow[];
  };
  /** The last 30 UTC days oldest first, today last, none left out: `day` is the day's start in ms. `use` counts uses of the person's own memories, `notRelevant` the marks "not relevant" on them. */
  usage: { day: number; use: number; notRelevant: number }[];
  health: { projects: OverviewHealthRow[]; global: OverviewHealthRow; total: Omit<OverviewHealthRow, 'id' | 'name'>; truncated: boolean };
}

type Who = Parameters<typeof consoleActorOf>[0];

/**
 * The dashboard's figures for the signed-in person. Only this records the visit, reads the memories to count them and notes an Admin member's read of a project's memories: the plain overview the menu asks for on every page does none of it.
 */
export async function overviewDashboard(
  d: PeerDeps, who: Who, projects: readonly { id: number; name: string }[], logged: (projectIds: Iterable<number>) => Promise<void>,
): Promise<OverviewDashboard> {
  const { fleet } = d;
  const now = fleet.now();
  const brain = fleet.brainFor({ personId: who.id });
  const { previous } = await brain.recordVisit(who.id, now);

  const listed = await allListed(brain, who.reader, { sort: 'changed' }, (id) => fleet.brainSearch.index.weightAt(id, now));
  // Another person's memory that was pinned and shared into a conversation the person is in is readable but is not theirs to count here: only their own memories and their projects' are.
  const rows = listed.rows.filter((m) => m.kind === 'project' || m.ownerId === who.id);
  await logged(rows.flatMap((m) => (m.kind === 'project' && m.projectId !== null ? [m.projectId] : [])));

  const today = dayOf(now);
  const days = await brain.usesOfOwner(who.id, today - (USAGE_DAYS - 1), today);
  const usage = Array.from({ length: USAGE_DAYS }, (_, i) => {
    const day = today - (USAGE_DAYS - 1) + i;
    return { day: day * DAY_MS, use: days.filter((r) => r.day === day && r.kind === 'use').reduce((a, r) => a + r.n, 0), notRelevant: days.filter((r) => r.day === day && r.kind !== 'use').reduce((a, r) => a + r.n, 0) };
  });

  let since: OverviewDashboard['since'] = { changed: 0, uses: 0, votes: { up: 0, down: 0 }, rows: [] };
  if (previous !== null) {
    const changed = rows.filter((m) => m.updatedAt > previous).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    const first = dayOf(previous) + 1;
    // Who wrote each change is the author of the current version (a memory's `writtenBy` is who made it first), read without opening any text.
    const authors = new Map((await brain.versionAuthors(changed.flatMap((m) => (m.versionId === null ? [] : [m.versionId])))).map((a) => [a.versionId, a]));
    since = {
      changed: changed.length,
      uses: usage.filter((u) => u.day / DAY_MS >= first).reduce((a, u) => a + u.use, 0),
      votes: await brain.votesOnOwner(who.id, previous),
      rows: changed.slice(0, CHANGED_ROWS).map((m) => ({
        id: m.id, name: m.name, kind: m.kind, projectId: m.projectId, version: m.versionId, changedAt: m.updatedAt, by: authors.get(m.versionId ?? '')?.name ?? m.writtenByName, byKind: authors.get(m.versionId ?? '')?.kind ?? 'person', byYou: authors.get(m.versionId ?? '')?.kind === 'person' && authors.get(m.versionId ?? '')?.id === String(who.id),
      })),
    };
  }
  // Uses before the visit's own day are in the chart, so a first visit still has its chart and no "since" figure.
  return { lastVisit: previous, since, usage, health: await healthOf(brain, projects, rows, listed.total > listed.rows.length, now) };
}

/** The six counts of "Needs you", which the menu shows on every page. Each is the number its own page lists, read through the service or store that page reads; nothing is written. */
export async function overviewNeeds(d: PeerDeps, requests: BrainRequests, who: Who): Promise<OverviewNeeds> {
  const brain = d.fleet.brainFor({ personId: who.id });
  const actor = consoleActorOf(who);
  let toDecide = 0;
  for (const projectId of who.reader.maintainerOf ?? []) toDecide += (await brain.listRequests({ projectId, states: ['open'] }, { page: 1, pageSize: 1 })).total;
  const [offers, uploads, conflicts, review] = await Promise.all([
    new BrainOfferService(d).inbox(actor, { page: 1, pageSize: 1 }),
    d.fleet.brainSync.imports(who.id),
    brain.openConflictsOf(who.id),
    new BrainReviewService(d, requests).list(actor, { state: 'open' }),
  ]);
  // A first sync that was applied waits for its machine, not for the person.
  const n = { requests: toDecide, offers: offers.total, conflicts: conflicts.length, imports: uploads.filter((u) => u.kind === 'import' && !u.items.some((i) => i.approved)).length,paused: uploads.filter((u) => u.kind === 'pause').length, review: review.counts.open };
  return { ...n, total: n.requests + n.offers + n.conflicts + n.imports + n.paused + n.review };
}

/** "Might be stale or wrong": for each project of the person's and Global, how many memories they read are not checked in 90 days, voted down, never used or flagged. */
async function healthOf(brain: AuditedBrain, projects: readonly { id: number; name: string }[], rows: readonly ListedMemory[], truncated: boolean, now: number): Promise<OverviewDashboard['health']> {
  const down = new Set<string>();
  for (let i = 0; i < rows.length; i += AT_ONCE) {
    await Promise.all(rows.slice(i, i + AT_ONCE).map(async (m) => {
      if (hasDownVote((await brain.weightHistory(m.id)).events)) down.add(m.id);
    }));
  }
  const row = (id: number | null, name: string): OverviewHealthRow => {
    const ms = rows.filter((m) => m.projectId === id);
    return {
      id, name, memories: ms.length,
      stale: ms.filter((m) => m.checkedAt === null || now - m.checkedAt > STALE_DAYS * DAY_MS).length,
      down: ms.filter((m) => down.has(m.id)).length,
      never: ms.filter((m) => m.lastUsed === null).length,
      flagged: ms.filter((m) => m.state === 'flagged').length,
    };
  };
  const per = projects.map((p) => row(p.id, p.name));
  const global = row(null, 'Global');
  const all = [...per, global];
  const sum = (k: 'memories' | 'stale' | 'down' | 'never' | 'flagged'): number => all.reduce((a, r) => a + r[k], 0);
  return { projects: per, global, total: { memories: sum('memories'), stale: sum('stale'), down: sum('down'), never: sum('never'), flagged: sum('flagged') }, truncated };
}
