// Screens the adminmore standards samples are cut from (#1356): Admin's groups, archived channels, projects and memories pages,
// their dialogs, the reporter requests, and the pieces outside Admin that tell a person what an Admin did. See screens.tsx.
import { act, fireEvent, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { vi } from "vitest";
import { AdminError, type AdminApi, type ArchivedChannelRow } from "../admin/adminApi";
import { AdminMemoryPage } from "../admin/AdminMemoryPage";
import { ArchivedChannelsTab } from "../admin/ArchivedChannelsTab";
import { CreateUser } from "../admin/CreateUser";
import { DepartedPins } from "../admin/DepartedPins";
import { DeleteGroupDialog, GroupPeopleDialog, RenameGroupDialog } from "../admin/GroupDialogs";
import { MemoryRecordTab } from "../admin/MemoryRecordTab";
import { MemorySettingsTab } from "../admin/MemorySettingsTab";
import { PeopleMemoriesTab } from "../admin/PeopleMemories";
import { MachinesDialog, PersonGroupsDialog } from "../admin/PersonDialogs";
import { ProjectMemoriesPage } from "../admin/ProjectMemories";
import { ProjectsTab } from "../admin/ProjectsTab";
import { ReporterRequests, type AdminRequestRow } from "../admin/ReporterRequests";
import { RowMenu } from "../admin/RowMenu";
import { SearchPick } from "../admin/SearchPick";
import type { ChatApi } from "../chatData";
import { Console } from "../Console";
import { useCredentialsPage } from "../CredentialHistory";
import { CancelButton } from "../components/CancelButton";
import { MemoryPane } from "../components/MemoryPane";
import { NoticeDock } from "../components/NoticeDock";
import { TopBarSignIn } from "../components/SignIn";
import { RequestReadNotes, RequestReadsProvider, useRequestReads } from "../requestReads";
import type { AccessNoticesApi, CredentialsApi, GroupNoticesApi, MemoryNoticesApi, RequestsApi, RespondApi } from "../respondApi";
import { stateFrom } from "../testState";
import { UpdateHow } from "../UpdateHow";
import { RespondProvider } from "../useRespond";
import { Label } from "../versionLabel";
import type { Screen } from "./screens";

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const never = () => new Promise<never>(() => {});
const noop = () => {};

type Route = (method: string, path: string, url: string) => unknown;
/** An Admin API that answers from `route`, given the path with and without its query. */
const stub = (route: Route): AdminApi => (async (method: string, path: string) => route(method, path, path.split("?")[0]!)) as unknown as AdminApi;
const fail = (status: number, message: string, body?: Record<string, unknown>): never => {
  throw new AdminError(status, message, undefined, body);
};
const paged = <T,>(rows: T[], total = rows.length, pageSize = 50) => ({ total, page: 1, pageSize, rows });

type Step = () => unknown;
/** A screen of one component, then a list of steps: each runs after the page has settled from the one before. */
function view(make: () => ReactElement, ...steps: Step[]): Screen {
  return {
    make,
    act: async () => {
      await settle();
      for (const step of steps) {
        await act(async () => void (await step()));
        await settle();
      }
    },
  };
}
const admin = (el: () => ReactElement, ...steps: Step[]) => view(() => <div className="adminv">{el()}</div>, ...steps);
const button = (name: string | RegExp) => () => fireEvent.click(screen.getByRole("button", { name }));
const item = (name: string | RegExp) => () => fireEvent.click(within(document.querySelector<HTMLElement>("details[open]")!).getByRole("menuitem", { name }));
const testId = (id: string) => () => fireEvent.click(screen.getByTestId(id));
const type = (label: string | RegExp, value: string) => () => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = (label: string | RegExp) => () => fireEvent.click(screen.getByLabelText(label));

// ---- Create user, search to pick, a group's and a person's dialogs ----------------------------------------------------------

const GROUPS = [
  { id: 1, name: "platform", builtIn: false, memberCount: 4, has: false },
  { id: 2, name: "data", builtIn: false, memberCount: 0, has: true },
  { id: 3, name: "Administrators", builtIn: true, memberCount: 2, has: false },
];
const pickApi = stub(() => ({ total: 12, rows: GROUPS }));

const createUser = () => <CreateUser api={pickApi} onCreated={noop} onAdded={noop} onLocked={noop} />;
const searchGroups = (label: string | RegExp) => () => fireEvent.click(screen.getByRole("combobox", { name: label }));
const pickGroup = (name: RegExp) => () => fireEvent.click(screen.getByRole("option", { name }));

/** jsdom has no layout, so the chips' row and each chip are given widths that leave room for one chip and the button. */
function narrowChips(screenOf: Screen): Screen {
  let undo = noop;
  return {
    make: () => {
      const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const width = this.classList.contains("sg-chips") ? 180 : this.classList.contains("sg-more") ? 60 : 100;
        // The Create button sits on a line under the Groups field, so the chips go between them.
        const top = this.getAttribute("type") === "submit" ? 20 : 0;
        return { width, height: 10, top, bottom: top + 10, left: 0, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      });
      undo = () => spy.mockRestore();
      return screenOf.make();
    },
    act: screenOf.act,
    cleanup: () => undo(),
  };
}

const PEOPLE = [
  { id: 1, name: "Dana Whitlock", revokedAt: null, groupCount: 2, inAdministrators: true, soleOtherGroup: "platform" },
  { id: 2, name: "Priya Shah", revokedAt: null, groupCount: 1, inAdministrators: false, soleOtherGroup: "platform" },
  { id: 3, name: "Sam Ortiz", revokedAt: 50_000, groupCount: 1, inAdministrators: false, soleOtherGroup: "platform" },
];
const members = (rows: typeof PEOPLE, builtIn = false, total = rows.length) =>
  stub((_m, _p, url) => {
    if (url === "/session") return { personId: 1 };
    const group = { id: 1, name: builtIn ? "Administrators" : "platform", createdAt: 1, builtIn, memberCount: total, activeCount: Math.max(0, total - 1), hasChannel: true, onlyGroupCount: 1 };
    return { group, total, page: 1, pageSize: 50, rows };
  });
const groupPeople = (api: AdminApi, builtIn = false) => () => (
  <GroupPeopleDialog api={api} group={{ id: 1, name: builtIn ? "Administrators" : "platform", builtIn }} onClose={noop} onLocked={noop} onRemovedSelf={noop} onChanged={noop} />
);

const personGroups = (groupCount: number) =>
  stub((_m, _p, url) => {
    if (url === "/session") return { personId: 1 };
    const rows = [{ id: 1, name: "platform", builtIn: false, memberCount: 4 }, { id: 3, name: "Administrators", builtIn: true, memberCount: 2 }].slice(0, groupCount);
    return { person: { id: 2, name: "Priya Shah", revokedAt: null, groupCount, inAdministrators: groupCount > 1, soleOtherGroup: "platform" }, groupsTotal: 3, ...paged(rows) };
  });
const groupsOfPerson = (count: number) => () => <PersonGroupsDialog api={personGroups(count)} person={{ id: 2, name: "Priya Shah" }} onClose={noop} onLocked={noop} onRemovedSelf={noop} onChanged={noop} />;
const machinesOf = (rows: { name: string; lastSeenAt: number }[]) => () => (
  <MachinesDialog api={stub(() => ({ person: PEOPLE[1], machineCount: rows.length, ...paged(rows) }))} person={{ id: 2, name: "Priya Shah" }} onClose={noop} onLocked={noop} />
);

// ---- Archived channels -----------------------------------------------------------------------------------------------------

const request = (state: "open" | "refused" | "expired", over: Partial<NonNullable<ArchivedChannelRow["request"]>> = {}): NonNullable<ArchivedChannelRow["request"]> => ({
  state, requestedAt: 1_000_000, requestedById: 2, requestedByName: "Priya Shah", expiresAt: 1_000_000 + 7 * 86_400_000, endedAt: 1_500_000, endedById: 2, endedByName: "Priya Shah",
  adminsAtStart: 2, approved: [{ id: 2, name: "Priya Shah" }], pending: [{ id: 1, name: "Dana Whitlock" }], ...over,
});
const channel = (id: number, over: Partial<ArchivedChannelRow> = {}): ArchivedChannelRow => ({ id, name: `old-team-${id}`, group: `old-team-${id}`, archivedAt: 1_000_000, archivedByName: "Dana Whitlock", people: 4, messages: 120, ...over }) as ArchivedChannelRow;
const ARCHIVED = [channel(1), channel(2, { request: request("open") }), channel(3, { request: request("refused") }), channel(4, { request: request("expired"), archivedByName: undefined })];

function archived(rows: ArchivedChannelRow[], opts: { admins?: number; q?: string; refuse?: boolean } = {}) {
  const api = stub((method, _p, url) => {
    if (url === "/session") return { personId: 1 };
    if (url === "/groups") return paged([{ id: 3, name: "Administrators", builtIn: true, activeCount: opts.admins ?? 2 }]);
    if (method === "POST") return opts.refuse ? fail(409, "That group already exists") : { ok: true };
    return paged(rows);
  });
  return () => <ArchivedChannelsTab api={api} page={1} pageSize={50} q={opts.q ?? ""} sort="at" dir="desc" onPaging={noop} onCount={noop} onLocked={noop} />;
}
const actions = (name: string) => open(`Actions for ${name}`);
const LAST = [channel(5, { request: request("open") })];

// ---- Departed pins ---------------------------------------------------------------------------------------------------------

const DEPARTED = [{ personId: 9, name: "Sam Ortiz", why: "deleted", pins: 3, memories: 2, places: [{ name: "data-ml", kind: "group" }, { name: "release-notes", kind: "public" }], elsewhere: 1 }];
function departed(refuse = false) {
  const api = {
    departedPinners: async () => ({ people: DEPARTED }),
    assignPins: async () => fail(500, "HTTP 500"),
    pinRecipientsPath: () => "/chat/pin-recipients",
  } as never;
  const pick = stub(() => (refuse ? fail(500, "HTTP 500") : { total: 2, rows: [{ id: 2, name: "Priya Shah", canRead: true }, { id: 4, name: "Kim Lee", canRead: false, cannot: ["data-ml"] }] }));
  return () => <DepartedPins api={api} pick={pick} />;
}

// ---- Memory projects -------------------------------------------------------------------------------------------------------

const project = (id: number, over: Record<string, unknown> = {}) => ({
  id, name: "shop", createdAt: 1, names: ["shop", "shop-web"], groupCount: 1, groupNames: ["platform"], memberCount: 4, maintainerCount: 1, maintainerNames: ["Dana Whitlock"],
  memories: 6, kept: 5, flagged: 2, trashed: 1, requests: 4, viewerMember: false, ...over,
});
const EMPTY_PROJECT = { name: "docs", names: ["docs"], groupCount: 0, groupNames: [], memberCount: 0, maintainerCount: 0, maintainerNames: [], memories: 0, kept: 0, flagged: 0, trashed: 0, requests: 0 };
const GROUP_ROW = { id: 1, name: "platform", people: 4, assignedAt: 1, peopleNames: ["Dana Whitlock", "Priya Shah"] };
const MAINTAINERS = [
  { id: 1, name: "Dana Whitlock", appointed: false, admin: true, appointedAt: 1, appointedBy: null, inGroups: ["platform"] },
  { id: 2, name: "Priya Shah", appointed: true, admin: false, appointedAt: 1, appointedBy: "Dana Whitlock", inGroups: ["platform"] },
];
function projectsApi(projects: ReturnType<typeof project>[], opts: { many?: boolean; refuse?: boolean } = {}) {
  return stub((method, _p, url) => {
    if (opts.refuse && method !== "GET") return fail(409, "A project is already called shop");
    const m = /^\/brain\/projects\/(\d+)(?:\/(\w+))?(?:\/pick)?$/.exec(url);
    if (url === "/brain/projects/pick") return { total: 1, rows: [{ id: 2, name: "docs" }] };
    if (!m) return paged(projects, opts.many ? 60 : projects.length);
    const p = projects.find((x) => x.id === Number(m[1]))!;
    if (!m[2]) return { ...p, repoNames: p.names.map((name) => ({ name, addedAt: 1 })) };
    if (m[2] === "groups") return paged(p.groupCount ? [GROUP_ROW] : [], p.groupCount ? (opts.many ? 30 : 1) : 0, 25);
    return { ...paged(p.maintainerCount ? MAINTAINERS : [], p.maintainerCount ? (opts.many ? 30 : 2) : 0, 25), viewerId: 2 };
  });
}
const projects = (api: AdminApi) => () => <ProjectsTab api={api} page={1} pageSize={50} sort="name" dir="asc" onPaging={noop} onCount={noop} onLocked={noop} />;
const ONE = [project(1), project(2, EMPTY_PROJECT)];
const manage = (name: string) => button(`Manage ${name}`);

// ---- Memories: told reads --------------------------------------------------------------------------------------------------

const CONFIRM = { who: { names: ["Sam Ortiz"], more: 0 }, console: "Dana (an Admin) is reading your memories.", reporter: "Dana (an Admin) is reading your memories.", sessions: 1, empty: false, noSession: false };
const confirmFirst = (path: string, quiet: boolean) => {
  if (!quiet && !path.includes("confirm=1")) fail(409, "confirm it", { ok: false, code: "confirm", confirm: CONFIRM });
};
const memory = (id: string, over: Record<string, unknown> = {}) => ({
  id, type: "feedback", state: "active", name: `feedback_${id}`, description: "Say what to run before a pull request", tags: ["api"], createdAt: 500_000, updatedAt: 1_500_000, checkedAt: null, project: { id: 3, name: "podium" }, writtenByName: "Sam Ortiz", ...over,
});
const LIST = [memory("m1"), memory("m2", { state: "flagged" }), memory("m3", { state: "trashed", trashedAt: 1_800_000, trashReason: "Out of date", endsAt: 3_000_000_000, project: null })];
const FLAGS = [{ personId: 2, person: "Priya Shah", at: 1_600_000, reason: "It names an old command." }, { personId: 4, person: "Kim Lee", at: 1_700_000, reason: null }];
const LOG = [
  { id: 1, t: 1_900_000, act: "open", memoryId: "m1", personId: 7, agentName: "claude", loadedCount: null },
  { id: 2, t: 1_800_000, act: "session-load", memoryId: null, personId: 7, agentName: null, loadedCount: 4 },
  { id: 3, t: 1_700_000, act: "search", memoryId: null, personId: 7, agentName: null, loadedCount: 2, query: "deploy keys" },
];

function projectMemories(opts: { member?: boolean; rows?: unknown[]; log?: unknown[]; refuse?: string } = {}) {
  const member = opts.member ?? false;
  const rows = opts.rows ?? LIST;
  const api = stub((_m, path, url) => {
    if (opts.refuse) return fail(403, opts.refuse);
    if (url.endsWith("/reading")) return { ok: true };
    confirmFirst(path, member);
    if (url.endsWith("/log")) return { total: (opts.log ?? LOG).length, page: 1, pageSize: 25, entries: opts.log ?? LOG };
    const told = member ? { names: [], more: 0 } : { names: ["Ed Novak", "Kim Lee"], more: 0 };
    const listed = member ? rows.map((r) => ({ ...(r as object), weight: 4.25, lastUsed: 1_900_000 })) : rows;
    if (path.includes("q=")) return { ...paged(listed, listed.length, listed.length), member, told, search: { q: "deploy", more: true } };
    return { ...paged(listed, listed.length, 25), member, told };
  });
  return (start: "memories" | "log" = "memories") => () => <ProjectMemoriesPage api={api} project={{ id: 3, name: "podium" }} start={start} onBack={noop} onLocked={noop} />;
}

function peopleMemories(people: unknown[], rows: unknown[] = LIST) {
  const api = stub((_m, path, url) => {
    if (url.endsWith("/reading")) return { ok: true };
    if (url === "/brain/people") return { ...paged(people, people.length, 25), sort: "name", dir: "asc", counted: 500 };
    confirmFirst(path, false);
    return { person: { id: 7, name: "Sam Ortiz" }, ...paged(rows, rows.length, 25), told: { names: ["Sam Ortiz"], more: 0 } };
  });
  return () => <PeopleMemoriesTab api={api} onLocked={noop} />;
}
const HOLDERS = [{ id: 7, name: "Sam Ortiz", revoked: false, memories: 3, trashed: 1 }, { id: 8, name: "Kim Lee", revoked: true, memories: 0, trashed: 0 }];

function oneMemory(over: Record<string, unknown>, opts: { member?: boolean; kind?: "person" | "project"; flags?: boolean } = {}) {
  const person = (opts.kind ?? "person") === "person";
  const api = stub((_m, path, url) => {
    if (url.endsWith("/reading")) return { ok: true };
    confirmFirst(path, opts.member ?? false);
    if (url.endsWith("/log")) return { total: LOG.length, page: 1, pageSize: 25, entries: LOG };
    return {
      memory: { ...memory("m1"), kind: person ? "personal" : "project", body: "Run the tests first.\n\nThen open the pull request.", resources: [{ id: "r1", name: "notes.md", description: "Notes", content: "npm test" }], ...(opts.member ? { weight: 4.25 } : {}), ...over },
      versions: [{ id: "v2", t: 1_500_000, authorKind: "person", authorName: "Sam Ortiz", current: true }, { id: "v1", t: 500_000, authorKind: "agent", authorName: null, current: false }],
      told: opts.member ? { names: [], more: 0 } : { names: ["Sam Ortiz"], more: 0 },
      ...(opts.flags ? { flaggedBy: FLAGS } : {}),
    };
  });
  const scope = person ? { kind: "person" as const, person: { id: 7, name: "Sam Ortiz" } } : { kind: "project" as const, project: { id: 3, name: "podium" } };
  return () => <AdminMemoryPage api={api} id="m1" name="feedback_m1" scope={scope} backLabel="All memories" onBack={noop} onStop={noop} onLocked={noop} />;
}
const yes = testId("read-confirm-yes");

// ---- Memory record and settings --------------------------------------------------------------------------------------------

const alert = (id: number, active: boolean) => ({ id, t: 1_900_000 - id * 1000, projectId: 3, projectName: "podium", byName: "Dana Whitlock", head: "Dana Whitlock (an Admin) joined, read and left.", rest: "1 read of 3 memories.", active });
const READ = { what: "read", scope: "person", aboutId: 7, about: "Sam Ortiz", admin: "Dana Whitlock", at: 1_800_000, endedAt: 1_850_000, text: "Read Sam Ortiz's memories", told: ["Sam Ortiz"], toldMore: 0 };
function record(rows: unknown[], alerts: ReturnType<typeof alert>[], total?: number) {
  const api = stub((_m, _p, url) => (url === "/brain/access-alerts" ? paged(alerts) : { ...paged(rows, total ?? rows.length, 100), show: "all" }));
  return () => <MemoryRecordTab api={api} onCount={noop} onLocked={noop} />;
}
const LIMIT_KEYS = ["body", "resources", "name", "trashDays", "tombstoneDays"];
function settings(on: boolean, weights = true) {
  const api = stub((method) => {
    if (method !== "GET") return { more: true };
    return {
      on,
      weights: weights ? { use: 1, up: 3, notRelevant: -1, down: -3, useCap: 10, halfLifeDays: 90 } : null,
      limits: Object.fromEntries(LIMIT_KEYS.map((k) => [k, 30])),
      ranges: Object.fromEntries(LIMIT_KEYS.map((k) => [k, { min: 1, max: 1000 }])),
    };
  });
  return () => <MemorySettingsTab api={api} onLocked={noop} />;
}
const badLimit: Step[] = [type("Days a deleted memory can be restored", "0"), () => fireEvent.blur(screen.getByLabelText("Days a deleted memory can be restored"))];

// ---- Reporter requests -----------------------------------------------------------------------------------------------------

const end = (machine: string, name: string | null) => ({ machine, name });
const REQUESTS: AdminRequestRow[] = [
  { id: "m1", kind: "message", at: 1_900_000, from: end("studio-m2", "api-refactor"), to: end("ci-01", "release-notes"), fromKey: "a", toKey: "b", level: null, by: "api-refactor", hasWords: true },
  { id: "a1", kind: "access", at: 1_800_000, from: end("studio-m2", "docs-writer"), to: end("ci-01", null), fromKey: "a", toKey: "b", level: "send", by: "docs-writer", hasWords: true },
  { id: "p1", kind: "proposal", at: 1_700_000, from: end("studio-m2", null), to: end("ci-01", null), fromKey: "a", toKey: "b", level: "see", by: "Admin", hasWords: false },
];
function reporterRequests(rows: AdminRequestRow[], own = false, gone = false) {
  const api = stub((_m, _p, url) => (url.endsWith("/read") ? (gone ? fail(410, "gone") : { own, text: "The v2 invoice routes are in. Should I update the client?" }) : { ok: true }));
  return () => <ReporterRequests api={api} reporterKey="a" owner="Dana" own={own} viewer="Root" requests={paged(rows)} now={2_000_000} onPage={noop} onSize={noop} onReload={noop} onLocked={noop} onSwitchedOff={noop} />;
}
const readMessage = button(/^Read message…/);

// ---- Outside Admin ---------------------------------------------------------------------------------------------------------

const ME = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };
const me = (over: Record<string, unknown> = {}) => ({ me: async () => ME, ...over }) as unknown as RespondApi;

const QUERIES = [
  { id: "q2", t: 1_900_000, sessionId: "s1", text: "how do we ship a release", projectId: 1, ms: 40, memories: [{ id: "m1", name: "release train" }], gone: 1 },
  { id: "q1", t: 1_800_000, sessionId: "s1", text: "Port the invoice endpoints and keep the old routes working. ".repeat(5), projectId: 1, ms: 40, memories: [], gone: 0 },
];
function pane(rows: typeof QUERIES, total = rows.length, owner = 1): Screen {
  const fetchQueries = async () => ({ ok: true as const, total, page: 1, pageSize: 25, rows });
  return view(() => (
    <RespondProvider api={me()} flagsOn diffOn={false} historyOn={false}>
      <div className="mb feedmb respondmb">
        <MemoryPane s={{ id: "s1", owner: owner === 1 ? "Ed" : "Dana", ownerId: owner }} every={15} fetchQueries={fetchQueries} />
      </div>
    </RespondProvider>
  ));
}

const read = (id: string, live: boolean) => ({ id, requestId: `r${id}`, admin: "Dana", startedAt: 1_900_000, lastSeenAt: 1_990_000, live, until: 9_000_000, unseen: false, did: "read a held message in your Podium conversation", doing: "reading a held message in your Podium conversation between api-refactor and release-notes" });
function Records() {
  return <RequestReadNotes records={useRequestReads()?.records ?? []} />;
}
function requestReads(): Screen {
  const records = [read("1", true), read("2", false), read("3", false), read("4", false), read("5", false)];
  const api = me({ requestReads: async () => ({ ok: true, serverTime: 2_000_000, records }), requestReadsSeen: async () => ({ ok: true, seen: 0 }) });
  return view(() => (
    <RespondProvider api={api} flagsOn diffOn={false} historyOn={false} peersOn>
      <RequestReadsProvider rev={0}>
        <div className="top">
          <TopBarSignIn myReporters={{ count: 0, current: false, off: false }} />
        </div>
        <Records />
      </RequestReadsProvider>
    </RespondProvider>
  ));
}

interface Owed {
  access?: unknown;
  channels?: unknown;
  groups?: unknown[];
  projects?: unknown[];
  memory?: unknown;
  credentials?: unknown[];
}
/** The console around an empty page: every source of a notice with a stand-in for its API, the corner and the notifications area. */
function consoleWith(owed: Owed, menu = false, ...steps: Step[]): Screen {
  const quiet = new Proxy({}, { get: () => never }) as unknown as ChatApi;
  return view(
    () => (
      <Console
        state={stateFrom({})}
        respondApi={me()}
        chatApi={quiet}
        accessNoticesApi={{ read: async () => ({ ok: true, serverTime: 2_000_000, notices: [], alerts: [], ...(owed.access as object) }), channelReads: async () => ({ ok: true, serverTime: 2_000_000, live: [], ended: [], ...(owed.channels as object) }), acknowledge: never, seen: never, projectSeen: never } as unknown as AccessNoticesApi}
        groupNoticesApi={{ read: async () => ({ notices: owed.groups ?? [] }), acknowledge: never } as unknown as GroupNoticesApi}
        projectNoticesApi={{ notices: async () => ({ notices: owed.projects ?? [] }) } as unknown as RequestsApi}
        memoryNoticesApi={{ read: async () => ({ ok: true, serverTime: 2_000_000, live: [], ended: [], acts: [], ...(owed.memory as object) }), seen: never } as unknown as MemoryNoticesApi}
        credentialsApi={{ read: async () => ({ serverTime: 2_000_000, notices: owed.credentials ?? [], history: paged([]) }) } as unknown as CredentialsApi}
      >
        {menu && <RowMenu label="Actions" groups={[{ heading: "Person", items: [{ label: "Rename", act: "rename" }] }]} onChoose={noop} />}
        <NoticeDock />
      </Console>
    ),
    ...steps,
  );
}
const openList = () => fireEvent.click(document.querySelector(".cbell")!);
const holdCard = () => fireEvent.focus(document.querySelector(".cnote .x")!);
const closeListed = () => fireEvent.click(document.querySelector(".nlist .cnote .x")!);

const ALERT = { id: 1, at: 1_900_000, until: 9_000_000, text: "Dana joined, read and left podium.", head: "Dana (an Admin) joined, read and left.", rest: "1 read of 3 memories.", stays: "It stays for 30 days." };
const notice = (kind: string, over: Record<string, unknown> = {}) => ({
  id: 1, groupId: 1, group: "platform", action: "added", personName: "Priya Shah", byName: "Dana", byAdmin: true, at: 1_900_000, kind, severity: "info", closeOnly: false, ...over,
});
const EVERY: Owed = {
  access: { alerts: [ALERT], notices: [{ id: 4, ids: [4], at: 1_850_000, severity: "warning", text: "Dana (an Admin) removed you from platform. You can no longer read podium.", acknowledge: null }] },
  channels: { live: [{ groupId: 1, group: "platform", admin: "Dana", since: 1_950_000, until: 9_000_000, severity: "critical", text: "Dana (an Admin) is reading #platform." }] },
  groups: [notice("member"), notice("admin", { id: 2, action: "delete_requested", severity: "warning", link: "Admin > Archived channels", detail: { approved: 1, of: 2, admins: 2, expiresAt: 600_000_000 } })],
  projects: [{ id: "n1", at: 1_700_000, kind: "request-new", severity: "info", projectId: 3, head: "A new request for podium.", rest: "Priya Shah asks to change release train.", link: { label: "Open the request", page: "request", projectId: 3, requestId: "r1" } }],
  memory: { acts: [{ id: "a1", kind: "memory_deleted", admin: "Dana", at: 1_600_000, text: "Dana (an Admin) deleted your memory release train.", thread: "t1" }] },
  credentials: [{ id: "c1", kind: "token_rotated", at: 1_500_000, byName: "Dana", firstUsedAt: 1_600_000, firstUsedDetail: null, personName: "Ed", mine: true, projects: [] }],
};
const INFO: Owed = { memory: { ended: [{ thread: "t1", admin: "Dana", startedAt: 1_000_000, endedAt: 1_100_000, until: 0, severity: "info", text: "Dana (an Admin) read your memories from 12:16 to 12:18." }] } };
const CRIT: Owed = { access: { alerts: [ALERT] } };

const CREDENTIAL = { id: "c1", kind: "token_rotated", at: 1_500_000, byName: "Dana", firstUsedAt: 1_600_000, firstUsedDetail: null };
function History({ api }: { api: CredentialsApi }) {
  return <>{useCredentialsPage(api, true, 0).history}</>;
}
const history = (answer: () => Promise<unknown>) => view(() => <History api={{ read: answer } as unknown as CredentialsApi} />);

export const ADMINMORE_SCREENS: Record<string, Screen> = {
  "adminmore-create": admin(createUser, searchGroups(/^Groups/)),
  "adminmore-create-picked": narrowChips(admin(createUser, searchGroups(/^Groups/), pickGroup(/^platform/), searchGroups(/^Groups/), pickGroup(/^Administrators/))),
  "adminmore-create-ask": admin(createUser, type("Name", "Dana Whitlock"), searchGroups(/^Groups/), pickGroup(/^Administrators/), button("Create user")),
  "adminmore-create-all": admin(createUser, searchGroups(/^Groups/), pickGroup(/^platform/), searchGroups(/^Groups/), pickGroup(/^Administrators/), () => fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } })),
  "adminmore-create-list": narrowChips(admin(createUser, searchGroups(/^Groups/), pickGroup(/^platform/), searchGroups(/^Groups/), pickGroup(/^Administrators/), button(/show all 2 picked groups/))),
  "adminmore-pick-none": admin(
    () => <SearchPick api={stub(() => ({ total: 0, rows: [] }))} id="pick" label="Add a group" one="group" many="groups" path="/groups/pick" option={(g: { name: string }) => ({ key: 1, name: g.name, sub: "", off: "" })} onPick={noop} onError={noop} />,
    searchGroups("Add a group"),
    () => fireEvent.change(screen.getByRole("combobox"), { target: { value: "zzz" } }),
  ),
  "adminmore-pick-failed": admin(
    () => <SearchPick api={stub(() => fail(500, "HTTP 500"))} id="pick" label="Add a group" one="group" many="groups" path="/groups/pick" option={() => ({ key: 1, name: "", sub: "", off: "" })} onPick={noop} onError={noop} />,
    searchGroups("Add a group"),
  ),
  "adminmore-pick-why": admin(() => <SearchPick api={pickApi} id="pick" label="Add a group" one="group" many="groups" path="/groups/pick" why="Their token is revoked." option={() => ({ key: 1, name: "", sub: "", off: "" })} onPick={noop} onError={noop} />),
  "adminmore-group-people": admin(groupPeople(members(PEOPLE, false, 60))),
  "adminmore-group-empty": admin(groupPeople(members([]))),
  "adminmore-group-remove-admin": admin(groupPeople(members(PEOPLE, true), true), button("Remove Dana Whitlock from Administrators")),
  "adminmore-group-delete": admin(() => <DeleteGroupDialog api={stub(() => ({ id: 1, name: "platform", memberCount: 4, onlyGroupCount: 1, hasChannel: true }))} group={{ id: 1, name: "platform" }} onClose={noop} onDeleted={noop} onLocked={noop} />),
  "adminmore-group-rename": admin(() => <RenameGroupDialog api={stub(() => fail(409, "That group already exists"))} group={{ id: 1, name: "platform" }} onClose={noop} onRenamed={noop} onLocked={noop} />, type("New name", "data"), button("Rename group")),
  "adminmore-person-groups": admin(groupsOfPerson(2)),
  "adminmore-person-nogroups": admin(groupsOfPerson(0)),
  "adminmore-person-machines": admin(machinesOf([{ name: "studio-m2 (9f3a)", lastSeenAt: 1_900_000 }, { name: "ci-01", lastSeenAt: 1_000_000 }])),
  "adminmore-person-nomachines": admin(machinesOf([])),
  "adminmore-archived": admin(archived(ARCHIVED)),
  "adminmore-archived-menu": admin(archived(ARCHIVED), actions("old-team-1")),
  "adminmore-archived-none": admin(archived([])),
  "adminmore-archived-nomatch": admin(archived([], { q: "zzz" })),
  "adminmore-archived-unarchive": admin(archived(ARCHIVED, { refuse: true }), actions("old-team-1"), item("Unarchive"), button("Unarchive channel")),
  "adminmore-archived-ask": admin(archived(ARCHIVED), actions("old-team-1"), item("Request permanent delete")),
  "adminmore-archived-single": admin(archived(ARCHIVED, { admins: 1 }), actions("old-team-1"), item("Delete permanently")),
  "adminmore-archived-last": admin(archived(LAST), actions("old-team-5"), item("Approve")),
  "adminmore-departed": admin(departed()),
  "adminmore-departed-dialog": admin(departed(), button("Assign…"), () => fireEvent.click(screen.getByRole("combobox")), () => fireEvent.click(screen.getByRole("option", { name: /Priya/ })), testId("admin-departed-pins-assign")),
  "adminmore-departed-search": admin(departed(), button("Assign…"), () => fireEvent.click(screen.getByRole("combobox"))),
  "adminmore-projects": admin(projects(projectsApi(ONE, { many: true }))),
  "adminmore-projects-empty": admin(projects(projectsApi([]))),
  "adminmore-projects-refused": admin(projects(projectsApi([], { refuse: true })), type("Repository name", "shop"), button("Add project")),
  "adminmore-project": admin(projects(projectsApi(ONE, { many: true })), manage("shop")),
  "adminmore-project-empty": admin(projects(projectsApi([project(1, EMPTY_PROJECT)])), manage("docs")),
  "adminmore-project-remove": admin(projects(projectsApi(ONE)), manage("shop"), button("Remove the platform group")),
  "adminmore-project-rename": admin(projects(projectsApi(ONE)), manage("shop"), testId("project-rename")),
  "adminmore-project-move": admin(projects(projectsApi(ONE)), manage("shop"), button("Move shop-web to another project"), () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("combobox"))),
  "adminmore-reading-confirm": admin(projectMemories()()),
  "adminmore-reading": admin(projectMemories()(), yes),
  "adminmore-reading-member": admin(projectMemories({ member: true })()),
  "adminmore-reading-search": admin(projectMemories({ member: true })(), type("Search", "deploy"), testId("project-memories-search-go")),
  "adminmore-reading-none": admin(projectMemories({ member: true, rows: [] })()),
  "adminmore-reading-refused": admin(projectMemories({ refuse: "The brain is off." })()),
  "adminmore-reading-menu": admin(projectMemories({ member: true })(), actions("feedback_m1")),
  "adminmore-reading-log": admin(projectMemories()("log"), yes),
  "adminmore-reading-log-empty": admin(projectMemories({ member: true, log: [] })("log")),
  "adminmore-remove-delete": admin(projectMemories()(), yes, actions("feedback_m1"), item("Delete…"), testId("remove-memory-yes")),
  "adminmore-remove-purge": admin(projectMemories()(), yes, actions("feedback_m1"), item("Purge: exposed secret…")),
  "adminmore-people": admin(peopleMemories(HOLDERS)),
  "adminmore-people-none": admin(peopleMemories([])),
  "adminmore-people-confirm": admin(peopleMemories(HOLDERS), button("Read Sam Ortiz's memories")),
  "adminmore-people-list": admin(peopleMemories(HOLDERS), button("Read Sam Ortiz's memories"), yes),
  "adminmore-memory-confirm": admin(oneMemory({})),
  "adminmore-memory": admin(oneMemory({ state: "flagged" }, { flags: true }), yes),
  "adminmore-memory-member": admin(oneMemory({}, { member: true, kind: "project" }), () => undefined),
  "adminmore-memory-deleted": admin(oneMemory({ state: "trashed", trashedByName: "Sam Ortiz", trashReason: "Out of date", endsAt: 3_000_000_000, resources: [], tags: [] }), yes),
  "adminmore-memory-purged": admin(oneMemory({ state: "deleted", deletedAt: 1_900_000, deletedByName: "Dana Whitlock", reason: "A key leaked", code: "secret" }), yes),
  "adminmore-record": admin(record([READ], [alert(1, true), alert(2, false)], 150)),
  "adminmore-record-none": admin(record([], [])),
  "adminmore-settings": admin(settings(true), ...badLimit),
  "adminmore-settings-noweights": admin(settings(false, false)),
  "adminmore-settings-confirm": admin(settings(false), testId("brain-switch")),
  "adminmore-requests": admin(reporterRequests(REQUESTS)),
  "adminmore-requests-confirm": admin(reporterRequests(REQUESTS), readMessage),
  "adminmore-requests-reading": admin(reporterRequests(REQUESTS), readMessage, button("Read and tell Dana")),
  "adminmore-requests-own": admin(reporterRequests(REQUESTS, true), button(/^Show message/)),
  "adminmore-requests-gone": admin(reporterRequests(REQUESTS, false, true), readMessage, button("Read and tell Dana")),
  "adminmore-requests-none": admin(reporterRequests([])),
  "adminmore-pane": pane(QUERIES, 60),
  "adminmore-pane-empty": pane([]),
  "adminmore-pane-other": pane([], 0, 2),
  "adminmore-request-reads": requestReads(),
  "adminmore-notices": consoleWith(EVERY),
  "adminmore-notices-list": consoleWith(EVERY, false, openList),
  "adminmore-notices-info": consoleWith(INFO),
  "adminmore-notices-held": consoleWith(INFO, false, holdCard),
  "adminmore-notices-menu": consoleWith(CRIT, true, open("Actions")),
  "adminmore-notices-empty": consoleWith({}, false, openList),
  "adminmore-notices-shut": consoleWith(CRIT, false, openList, closeListed),
  "adminmore-history": history(async () => ({ notices: [], history: paged([{ ...CREDENTIAL }, { id: "c2", kind: "config_reissued", at: 1_000_000, byName: "Admin", firstUsedAt: null, firstUsedDetail: null }], 60, 25) })),
  "adminmore-history-none": history(async () => ({ notices: [], history: paged([]) })),
  "adminmore-history-error": history(async () => Promise.reject(new Error("HTTP 500"))),
  "adminmore-update": view(() => (
    <p>
      Update podium-reporter on that machine: <UpdateHow harnesses={["claude-code", "opencode"]} />
    </p>
  )),
  "adminmore-version": view(() => (
    <p>
      <Label text="1.8.0-nightly-20261222+abc1234" />
    </p>
  )),
  "adminmore-cancel": view(() => (
    <p className="formacts">
      <CancelButton onClick={noop} />
    </p>
  )),
};
