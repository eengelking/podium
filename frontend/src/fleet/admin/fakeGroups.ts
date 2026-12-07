// The group routes of the in-memory /api/admin (#1390): memberships, machines, the two search-to-picks and the Groups page.
// It answers as server/src/admin/adminRouter.ts does, over the people and groups a test put in the fake server's state.

import type { ArchivedChannelRow } from "./adminApi";

export interface FakePerson {
  id: number;
  name: string;
  /** In the order they were added. */
  groupIds: number[];
  revokedAt: number | null;
  /** The person's reporter certificate (#587): absent means none. */
  certificate?: { notAfter: string; revoked: boolean } | null;
  machines?: { name: string; lastSeenAt: number }[];
}
export interface FakeGroup {
  id: number;
  name: string;
  builtIn?: boolean;
  /** Whether it has a channel; by default it has one when two people are in it, as the server makes one. */
  channel?: boolean;
}
export interface FakeMemberships {
  people: FakePerson[];
  groups: FakeGroup[];
  /** The person this Admin session is; null for the admin secret. */
  me: number | null;
  /** While set, adding or removing a membership fails with this status and message. */
  membershipError: { status: number; error: string } | null;
  /** While set, every list under a person or a group fails with a 500. */
  listsFail: boolean;
  /** While set, the groups list fails with a 500 (the page cannot count the Admins). */
  groupsFail: boolean;
  /** While set, deleting or creating a group fails with this status and message. */
  groupError: { status: number; error: string } | null;
  /** The groups the upgrade renamed to the channel format (#1504), as `GET /groups/renamed` lists them. */
  renames: { seq: number; t: number; groupId: number; from: string; to: string }[];
  /** While set, an approve or refuse finds the open request already lapsed and answers state "expired". */
  lapsed: boolean;
  /** The archived group channels (#1511), as `GET /archived-channels` lists them. */
  archived: ArchivedChannelRow[];
}

type Reply = [number, unknown];

const FORMAT = "A group name is 1 to 40 lowercase letters, digits or hyphens, and starts with a letter or digit.";
const adminsId = (s: FakeMemberships) => s.groups.find((g) => g.builtIn === true)?.id;
const membersOf = (s: FakeMemberships, id: number) => s.people.filter((p) => p.groupIds.includes(id));
const activeAdmins = (s: FakeMemberships) => membersOf(s, adminsId(s) ?? -1).filter((p) => p.revokedAt === null);

export function membershipOf(s: FakeMemberships, p: FakePerson) {
  const a = adminsId(s);
  const others = p.groupIds.filter((i) => i !== a);
  return {
    id: p.id,
    name: p.name,
    revokedAt: p.revokedAt,
    groupCount: p.groupIds.length,
    inAdministrators: a !== undefined && p.groupIds.includes(a),
    soleOtherGroup: others.length === 1 ? (s.groups.find((g) => g.id === others[0])?.name ?? null) : null,
  };
}

const groupRow = (s: FakeMemberships, g: FakeGroup) => ({
  id: g.id,
  name: g.name,
  createdAt: 1,
  builtIn: g.builtIn === true,
  memberCount: membersOf(s, g.id).length,
  activeCount: membersOf(s, g.id).filter((p) => p.revokedAt === null).length,
  hasChannel: g.channel ?? membersOf(s, g.id).length >= 2,
});
const summary = (s: FakeMemberships, g: FakeGroup) => ({ ...groupRow(s, g), onlyGroupCount: membersOf(s, g.id).filter((p) => p.groupIds.length === 1).length });

/** Searches by name, sorts by the column asked for and cuts the page, as every list route does. */
export function listed<T extends { name: string }>(url: URL, all: T[], sorts: Record<string, (x: T) => string | number>) {
  const q = (url.searchParams.get("q") ?? "").toLowerCase();
  const by = sorts[url.searchParams.get("sort") ?? "name"] ?? ((x: T) => x.name);
  const way = url.searchParams.get("dir") === "desc" ? -1 : 1;
  const found = all.filter((x) => x.name.toLowerCase().includes(q));
  const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
  found.sort((a, b) => cmp(by(a), by(b)) * way || cmp(a.name, b.name));
  const page = Number(url.searchParams.get("page") ?? 1);
  const pageSize = Number(url.searchParams.get("pageSize") ?? 50);
  return { total: found.length, page, pageSize, rows: found.slice((page - 1) * pageSize, page * pageSize) };
}

const picked = <T>(url: URL, all: (T & { name: string; has: boolean })[]) => {
  const q = (url.searchParams.get("q") ?? "").toLowerCase();
  const found = all.filter((x) => x.name.toLowerCase().includes(q)).sort((a, b) => Number(a.has) - Number(b.has) || a.name.localeCompare(b.name));
  return { total: found.length, rows: found.slice(0, 8) };
};

const missing: Reply = [404, { ok: false, error: "unknown person or group" }];
const broken: Reply = [500, { ok: false, error: "HTTP 500" }];

function change(s: FakeMemberships, add: boolean, p: FakePerson, g: FakeGroup): Reply {
  if (s.membershipError) return [s.membershipError.status, { ok: false, error: s.membershipError.error }];
  const had = p.groupIds.includes(g.id);
  if (!add && had && g.builtIn === true && p.revokedAt === null && activeAdmins(s).length === 1) return [400, { ok: false, error: `${p.name} is the last person in ${g.name} who can sign in. Add another person to it first.` }];
  if (add && !had) p.groupIds.push(g.id);
  if (!add) p.groupIds = p.groupIds.filter((i) => i !== g.id);
  return [200, { ok: true, changed: add !== had, locked: !add && g.builtIn === true && p.id === s.me }];
}

function underPerson(s: FakeMemberships, url: URL, method: string, m: RegExpExecArray): Reply {
  const p = s.people.find((x) => x.id === Number(m[1]));
  if (!p) return missing;
  if (m[3] !== undefined) {
    const g = s.groups.find((x) => x.id === Number(m[3]));
    return g ? change(s, method === "PUT", p, g) : missing;
  }
  if (s.listsFail) return broken;
  const person = membershipOf(s, p);
  if (m[2] === "machines") {
    const machines = p.machines ?? [];
    return [200, { person, machineCount: machines.length, ...listed(url, machines, { seen: (x) => x.lastSeenAt }) }];
  }
  const mine = s.groups.filter((g) => p.groupIds.includes(g.id)).map((g) => groupRow(s, g));
  return [200, { person, groupsTotal: s.groups.length, ...listed(url, mine, { count: (x) => x.memberCount }) }];
}

function underGroup(s: FakeMemberships, url: URL, method: string, m: RegExpExecArray, body: () => unknown): Reply {
  const g = s.groups.find((x) => x.id === Number(m[1]));
  if (!g) return [404, { ok: false, error: "unknown group" }];
  if (method === "DELETE") {
    if (s.groupError) return [s.groupError.status, { ok: false, error: s.groupError.error }];
    const removed = membersOf(s, g.id).length;
    for (const p of s.people) p.groupIds = p.groupIds.filter((i) => i !== g.id);
    s.groups = s.groups.filter((x) => x !== g);
    return [200, { ok: true, removed }];
  }
  if (method === "PUT") {
    if (s.groupError) return [s.groupError.status, { ok: false, error: s.groupError.error }];
    // As the server answers: the name is folded and checked as a new one is, and the built-in group is not for renaming.
    const name = String((body() as { name: string }).name).toLowerCase();
    if (g.builtIn === true) return [400, { ok: false, error: `${g.name} is built in and cannot be renamed` }];
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return [400, { ok: false, error: FORMAT }];
    if (s.groups.some((x) => x !== g && x.name.toLowerCase() === name)) return [409, { ok: false, error: "That group already exists" }];
    g.name = name;
    return [200, { ok: true, id: g.id, name }];
  }
  if (s.listsFail) return broken;
  if (!m[2]) return [200, summary(s, g)];
  const members = membersOf(s, g.id).map((p) => membershipOf(s, p));
  return [200, { group: summary(s, g), ...listed(url, members, { token: (x) => (x.revokedAt === null ? 0 : 1) }) }];
}

const refused = (status: number, code: string, error: string): Reply => [status, { ok: false, error, code }];

/** The permanent delete of an archived channel (#1496), as the server answers it: a named Admin only, every Admin approves, one refusal ends it, and the only Admin's own approval deletes at once. */
function deleteRoute(s: FakeMemberships, id: number, step: string): Reply {
  if (s.groupError) return [s.groupError.status, { ok: false, error: s.groupError.error }];
  if (s.me === null) return refused(403, "named-admin", "Sign in with your own name and token: the admin secret cannot ask for or answer a permanent delete");
  const row = s.archived.find((x) => x.id === id);
  if (!row) return refused(404, "not-found", "That channel is not archived");
  const r = row.request;
  const open = r?.state === "open" ? r : null;
  const gone = (approved: number, of: number): Reply => {
    s.archived = s.archived.filter((x) => x !== row);
    return [200, { ok: true, state: "deleted", approved, of }];
  };
  if (step === "request") {
    if (open) return refused(409, "already-open", "A request to delete this channel is already open");
    const admins = activeAdmins(s);
    if (admins.length <= 1) return gone(1, 1);
    const asker = admins.find((p) => p.id === s.me)!;
    row.request = { state: "open", requestedAt: Date.now(), requestedById: asker.id, requestedByName: asker.name, expiresAt: Date.now() + 7 * 86_400_000, endedAt: null, endedById: null, endedByName: null, adminsAtStart: admins.length, approved: [{ id: asker.id, name: asker.name }], pending: admins.filter((p) => p !== asker).map((p) => ({ id: p.id, name: p.name })) };
    return [200, { ok: true, state: "open", approved: 1, of: admins.length }];
  }
  if (!open) return refused(409, "not-open", "No request to delete this channel is open");
  if (step === "cancel") {
    if (open.requestedById !== s.me) return refused(403, "not-requester", "Only the Admin who asked can cancel the request");
    row.request = null;
    return [200, { ok: true }];
  }
  const mine = open.pending.find((a) => a.id === s.me);
  if (!mine) return refused(409, "already-answered", "That Admin has already answered this request");
  const of = open.approved.length + open.pending.length;
  if (s.lapsed) {
    row.request = { ...open, state: "expired", endedAt: Date.now(), pending: [] };
    return [200, { ok: true, state: "expired", approved: open.approved.length, of }];
  }
  if (step === "refuse") {
    row.request = { ...open, state: "refused", endedAt: Date.now(), endedById: mine.id, endedByName: mine.name, pending: [] };
    return [200, { ok: true, state: "refused", approved: open.approved.length, of }];
  }
  open.approved.push(mine);
  open.pending = open.pending.filter((a) => a !== mine);
  return open.pending.length === 0 ? gone(of, of) : [200, { ok: true, state: "open", approved: open.approved.length, of }];
}

/** The reply to a group route, or null when the path is none of them. */
export function groupRoutes(s: FakeMemberships, url: URL, path: string, method: string, body: () => unknown): Reply | null {
  if (path === "/people/pick") {
    const group = Number(url.searchParams.get("group"));
    return [200, picked(url, s.people.map((p) => ({ id: p.id, name: p.name, groupCount: p.groupIds.length, revoked: p.revokedAt !== null, has: p.groupIds.includes(group) })))];
  }
  if (path === "/groups/pick") {
    const person = s.people.find((p) => p.id === Number(url.searchParams.get("person")));
    const have = new Set([...(url.searchParams.get("have") ?? "").split(",").filter(Boolean).map(Number), ...(person?.groupIds ?? [])]);
    return [200, picked(url, s.groups.map((g) => ({ ...groupRow(s, g), has: have.has(g.id) })))];
  }
  if (path === "/groups/renamed" && method === "GET") return [200, { renames: s.renames }];
  if (path === "/archived-channels" && method === "GET") {
    if (s.listsFail) return broken;
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const sorts: Record<string, (x: ArchivedChannelRow) => string | number> = { name: (x) => x.name, group: (x) => x.group, at: (x) => x.archivedAt, people: (x) => x.people, messages: (x) => x.messages };
    const by = sorts[url.searchParams.get("sort") ?? "at"]!;
    const way = url.searchParams.get("dir") === "desc" ? -1 : 1;
    const found = s.archived.filter((x) => x.name.includes(q) || x.group.includes(q));
    const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
    found.sort((a, b) => cmp(by(a), by(b)) * way || cmp(a.name, b.name));
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 50);
    return [200, { total: found.length, page, pageSize, rows: found.slice((page - 1) * pageSize, page * pageSize) }];
  }
  const del = /^\/archived-channels\/(\d+)\/delete-request(?:\/(approve|refuse|cancel))?$/.exec(path);
  if (del && method === "POST") return deleteRoute(s, Number(del[1]), del[2] ?? "request");
  const unarchive = /^\/archived-channels\/(\d+)\/unarchive$/.exec(path);
  if (unarchive && method === "POST") {
    const row = s.archived.find((x) => x.id === Number(unarchive[1]));
    if (!row) return [404, { ok: false, error: "That channel is not archived", code: "not-found" }];
    if (row.request?.state === "open") return [409, { ok: false, error: "A request to delete this channel for good is open", code: "delete-pending" }];
    if (s.groupError) return [s.groupError.status, { ok: false, error: s.groupError.error }];
    // As the server refuses: another group has the original name.
    if (s.groups.some((g) => g.name.toLowerCase() === row.group)) return [409, { ok: false, error: "That group already exists", code: "name-taken" }];
    s.archived = s.archived.filter((x) => x !== row);
    s.groups.push({ id: row.id, name: row.group, channel: true });
    return [200, { ok: true, id: row.id, name: row.group }];
  }
  if (path === "/groups" && method === "GET") return s.groupsFail ? broken : [200, listed(url, s.groups.map((g) => groupRow(s, g)), { count: (x) => x.memberCount })];
  if (path === "/groups" && method === "POST") {
    if (s.groupError) return [s.groupError.status, { ok: false, error: s.groupError.error }];
    // The server folds the name and refuses one outside the channel format, with the reason it gives here.
    const name = String((body() as { name: string }).name).toLowerCase();
    if (name === "general" || name === "group") return [400, { ok: false, error: `"${name}" is reserved. ${FORMAT}` }];
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return [400, { ok: false, error: FORMAT }];
    if (s.groups.some((g) => g.name.toLowerCase() === name)) return [409, { ok: false, error: "That group already exists" }];
    const g = { id: s.groups.reduce((n, x) => Math.max(n, x.id), 0) + 1, name };
    s.groups.push(g);
    return [201, { ok: true, ...g }];
  }
  const person = /^\/people\/(\d+)\/(?:(machines)|groups(?:\/(\d+))?)$/.exec(path);
  if (person) return underPerson(s, url, method, person);
  const group = /^\/groups\/(\d+)(\/members)?$/.exec(path);
  return group ? underGroup(s, url, method, group, body) : null;
}
