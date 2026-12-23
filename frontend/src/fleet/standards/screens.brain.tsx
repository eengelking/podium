// Screens the brain standards samples are cut from (#1356). See screens.tsx. Each renders the real brain pages and windows of My reporters and My memories with written-out server answers.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { useState, type ReactElement, type ReactNode } from "react";
import { BrainAdminOff, BrainCell, BrainIndexing, BrainIntro, BrainReporters, MemoriesDialog, useBrainAccess, type BrainTab } from "../BrainSwitches";
import { DirectoryRules } from "../DirectoryRules";
import { MyMemoriesPage } from "../MyMemories";
import { InboxPage, OfferDialog } from "../OfferPages";
import { ProjectLogButton, ProjectLogPage } from "../ProjectLog";
import { AskToMaintain, HeldLine, NoMaintainerBar, RequestsLink } from "../ProjectState";
import { ClearFlagDialog, FlagDialog, SubmitToProject, SuggestChange } from "../RequestForms";
import { RequestsAllPage } from "../RequestsAllPage";
import { RequestsPage } from "../RequestsPage";
import { AdminReadingTag, RequestReadNotes, RequestReadsProvider, useRequestReads } from "../requestReads";
import { ConflictsPage, PausedPage } from "../SyncPages";
import {
  RespondError,
  type BrainAccess,
  type BrainApi,
  type BrainReporter,
  type BrainReporterState,
  type BrainSwitchesApi,
  type DirectoryRules as Rules,
  type MaintainedRequests,
  type MemoriesApi,
  type OffersApi,
  type OfferSummary,
  type ProjectRecordRead,
  type ProjectState,
  type RequestDetail,
  type RequestList,
  type RequestReadRecord,
  type RequestRow,
  type RequestsApi,
  type RespondApi,
  type SentOffer,
  type SyncApi,
  type SyncConflictDetail,
  type SyncFolder,
  type ImportUpload,
} from "../respondApi";
import { RespondProvider } from "../useRespond";
import type { RespondMe } from "../types";
import type { Screen } from "./screens";

const at = (day: number, h: number, m = 0) => Date.UTC(2026, 10, day, h, m);
const NOW = at(26, 15);
const DAY = 86_400_000;
const ME: RespondMe = { enabled: true, signedIn: true, name: "Lee Tran", id: 4, admin: false };
const uid = (c: string) => `${c.repeat(8)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(12)}`;

const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
/** Waits for the text that says the screen is drawn, then lets the other answers land. */
const shows = async (text: RegExp | string) => {
  await screen.findAllByText(text, undefined, { timeout: 4000 });
  await flush();
};
const button = (name: RegExp | string) => screen.findByRole("button", { name }, { timeout: 4000 });
const press = async (name: RegExp | string) => {
  fireEvent.click(await button(name));
  await flush();
};
const type = async (el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } });
  await flush();
};
const ok = <T,>(value: T) => async () => value;
const fail = (status: number, code: string, error: string) => async () => {
  throw new RespondError(status, { error, code });
};
const never = () => new Promise<never>(() => undefined);

/** A part of My memories or My reporters, inside the wrappers that give the Admin and memory styles their reach. */
const inPage = (children: ReactNode): ReactElement => (
  <main className="adminv">
    <div className="apage">
      <div className="apage-in">{children}</div>
    </div>
  </main>
);
const page = (make: () => ReactElement, shown: RegExp | string, after?: () => Promise<void>): Screen => ({
  make: () => inPage(make()),
  act: async () => {
    await shows(shown);
    await after?.();
  },
});

// ---- My reporters: the switches and the Memories window ------------------------------------------------------------

const copyState = (over: Partial<BrainReporterState> = {}): BrainReporterState => ({ line: "podium 1.8.0 ● 1 live · live brain", copy: { at: at(26, 14, 59), memories: 12 }, waiting: 0, outbox: [], reportedAt: NOW - 8000, ...over });
const reporter = (over: Partial<BrainReporter> = {}): BrainReporter => ({
  key: "m1", machine: "build-box", os: "Linux", version: "1.8.0", option: "memory", mode: "sync", on: true, access: "readwrite", syncDirection: "off", importAsked: false, effective: "sync", canWrite: true, outbox: over.status?.waiting ?? 0, status: null, state: "reporting", lastSeenAt: NOW - 20_000, ...over,
});
const memoryReporter = (over: Partial<BrainReporter> = {}) => reporter({ mode: "memory", effective: "memory", status: copyState(), ...over });
const access = (reporters: BrainReporter[], over: Partial<BrainAccess> = {}): BrainAccess => ({
  on: true, indexing: false, serverTime: NOW, reporters, projects: [{ id: 3, name: "podium" }, { id: 5, name: "garden-api" }], agents: [{ reporterKey: "m1", projectId: 3 }], others: ["orchard-site"], ...over,
});

const folder = (over: Partial<SyncFolder> = {}): SyncFolder => ({
  reporterKey: "m1", machine: "build-box", harness: "claude-code", folderId: "f1", label: "The podium memory folder", files: 12, state: "ok", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: NOW - 600_000,
  index: { all: { files: 12, bytes: 19_800 }, pinned: { files: 2, bytes: 900 } }, relinkTo: [], ...over,
});
const FOLDERS = [
  folder({ folderId: "moved", label: "The recipe-box memory folder", state: "moved", relinkTo: [{ folderId: "f9", label: "recipe-box-new", files: 21 }] }),
  folder({ folderId: "first", label: "The garden-api memory folder", state: "first", projectId: 5, projectName: "garden-api" }),
  folder({ folderId: "paused", label: "The orchard-site memory folder", state: "paused" }),
  folder({ folderId: "none", label: "The notes memory folder", state: "noproject", projectId: null, projectName: null }),
  folder({ folderId: "f1", includeGlobal: true, pinnedOnly: true }),
];

const syncFake = (folders: SyncFolder[] = FOLDERS) => ({ folders: async () => ({ ok: true as const, folders, projects: [{ id: 3, name: "podium" }, { id: 5, name: "garden-api" }] }) }) as unknown as SyncApi;

function Window({ data, tab, sync, target }: { data: BrainAccess; tab: BrainTab; sync?: SyncApi; target?: string }) {
  const [api] = useState(() => ({ access: async () => data, setImportAsk: never }) as unknown as BrainSwitchesApi);
  const state = useBrainAccess(api, true, data.on, 0);
  return <MemoriesDialog reporterKey="m1" state={state} adminOn={data.on} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} opener={null} tab={tab} sync={sync ?? syncFake()} target={target} onClose={() => {}} />;
}
const windowOn = (data: BrainAccess, tab: BrainTab, shown: RegExp | string, after?: () => Promise<void>, sync?: SyncApi, target?: string): Screen => ({
  make: () => inPage(<Window data={data} tab={tab} sync={sync} target={target} />),
  act: async () => {
    await shows(shown);
    await after?.();
  },
});

function Reporters({ data }: { data: BrainAccess }) {
  const [api] = useState(() => ({ access: async () => data }) as unknown as BrainSwitchesApi);
  const state = useBrainAccess(api, true, data.on, 0);
  return (
    <>
      <BrainAdminOff data={state.data} />
      <BrainIndexing data={state.data} />
      <BrainIntro data={state.data} />
      <BrainReporters state={state} adminOn={data.on} onOpen={() => {}} onGo={() => {}} />
    </>
  );
}

const MANY = access([
  memoryReporter({ key: "m1", machine: "build-box", status: copyState({ waiting: 2 }), outbox: 2 }),
  reporter({ key: "m2", machine: "laptop", os: "macOS", option: "off", on: false, effective: "off" }),
  reporter({ key: "m3", machine: "old-mac", os: "macOS", option: null, version: "1.7.2", on: false, effective: "off" }),
  reporter({ key: "m4", machine: "lab-pc", os: "Windows", state: "idle" }),
  reporter({ key: "m5", machine: "ci-01", on: false, effective: "off" }),
  memoryReporter({ key: "m6", machine: "away-box", state: "silent", lastSeenAt: at(25, 21, 10), status: copyState({ copy: { at: at(25, 21, 10), memories: 12 } }) }),
]);

// ---- directories with no git remote -------------------------------------------------------------------------------

const rules = (over: Partial<Rules> = {}): Rules => ({
  rules: { total: 1, page: 1, pageSize: 25, rows: [{ directory: "/notes/garden", project: "garden-api", createdAt: NOW }] },
  unruled: { total: 2, rows: ["/notes/a", "/notes/b"] },
  ...over,
});
const brainFake = (data: Rules, over: Partial<BrainApi> = {}) => ({ projects: async () => ({ projects: [{ id: 3, name: "podium" }] }), rules: async () => data, setRule: never, removeRule: never, ...over }) as unknown as BrainApi;
const dirs = (data: Rules, shown: RegExp | string, after?: () => Promise<void>, over: Partial<BrainApi> = {}): Screen => {
  const api = brainFake(data, over);
  return page(() => <DirectoryRules api={api} reporters={[{ key: "m1", machine: "build-box" }, { key: "m2", machine: "laptop" }]} />, shown, after);
};

// ---- paused syncs and conflicts -----------------------------------------------------------------------------------

const pauseItem = (pos: number, memoryId: string | null) => ({ pos, name: `reference_note_${pos}.md`, memoryId, scan: null, approved: false, type: "reference", title: `reference_note_${pos}`, description: `Where the ${pos === 0 ? "build" : "deploy"} notes are`, body: "b", tags: [], write: false, origin: null });
const pause: ImportUpload = { id: uid("a"), kind: "pause", reporterKey: "m1", machine: "dev-laptop", memoryMode: false, harness: "claude-code", folderId: "f1", createdAt: at(25, 9, 30), endsAt: at(30, 9), items: [pauseItem(0, uid("b")), pauseItem(1, null)] };
const paused = (uploads: ImportUpload[], shown: RegExp | string, after?: () => Promise<void>): Screen => {
  const api = { imports: async () => ({ ok: true as const, uploads }) } as unknown as SyncApi;
  return page(() => <PausedPage api={api} rev={0} />, shown, after);
};

const conflictRow = (id: string, name: string) => ({ id, memoryId: uid("c"), name, machine: "dev-laptop", harness: "claude-code", folderId: "f1", createdAt: at(25, 9, 30) });
const CONFLICTS = [conflictRow(uid("d"), "feedback_api-errors"), conflictRow(uid("e"), "reference_ports")];
const record = (body: string, description = "What an error says") => ({ type: "feedback" as const, name: "feedback_api-errors", description, body, tags: [], resources: [] });
const conflictDetail: SyncConflictDetail = {
  conflict: CONFLICTS[0]!,
  base: record("Every error says what went wrong.\nKeep it short.\nNever return a stack trace.\nLog it once."),
  baseAt: at(20, 12),
  server: record("Every error says what went wrong.\nKeep it short and plain.\nNever return a stack trace.\nLog it once.", "What an API error says"),
  local: record("Every error says what went wrong.\nKeep it under 80 words.\nNever return a stack trace.\nLog it once, with the request id.", "What every error says"),
  draft: record("Every error says what went wrong."),
  clean: false,
  fields: ["description", "body"],
  parts: {
    fields: [{ field: "description", base: "What an error says", local: "What every error says", server: "What an API error says" }, { field: "type", base: "project", local: "reference", server: "feedback" }, { field: "name", base: "feedback_errors", local: "feedback_every-error", server: "feedback_api-errors" }],
    tags: { local: ["api"], server: [] },
    body: [
      { kind: "same", lines: ["Every error says what went wrong."] },
      { kind: "conflict", line: 1, base: ["Keep it short."], local: ["Keep it under 80 words."], server: ["Keep it short and plain."] },
      { kind: "same", lines: ["Never return a stack trace."] },
      { kind: "auto", line: 3, side: "local", lines: ["Log it once, with the request id."] },
    ],
  },
};
const conflicts = (list: typeof CONFLICTS, shown: RegExp | string, after?: () => Promise<void>, over: Partial<Record<keyof SyncApi, unknown>> = {}): Screen => {
  const api = { conflicts: async () => ({ ok: true as const, conflicts: list }), conflict: async () => ({ ok: true as const, ...conflictDetail }), resolve: never, ...over } as unknown as SyncApi;
  return page(() => <ConflictsPage api={api} rev={0} selected={null} />, shown, after);
};
/** A choice is announced a moment after the press, so wait for it: the markup holds what the live region says. */
const chooseForAll = async () => {
  await press("Keep the server's for all");
  await settle(80);
};

// ---- offers -------------------------------------------------------------------------------------------------------

const offer = (over: Partial<OfferSummary> = {}): OfferSummary => ({ id: uid("1"), from: { id: 7, name: "Priya" }, projectId: 3, project: "podium", at: NOW - 3_600_000, expiresAt: NOW + 29 * DAY, type: "feedback", name: "feedback_retry-once", description: "Retry a failed job once, then stop.", tags: ["jobs"], ...over });
const OFFERS = [offer(), offer({ id: uid("2"), from: { id: 8, name: "Dana" }, type: "reference", name: "reference_ports", at: NOW - 3 * DAY })];
const sentOffer = (over: Partial<SentOffer> = {}): SentOffer => ({ id: "s1", memoryId: uid("3"), projectId: 3, memoryName: "prefer-tabs", versionAt: NOW - 3 * DAY, project: "podium", to: { id: 8, name: "Dana" }, at: NOW - DAY, expiresAt: NOW + 29 * DAY, state: "waiting", ...over });
const SENT = [sentOffer(), sentOffer({ id: "s2", memoryName: "", versionAt: null, to: { id: 7, name: "Priya" }, state: "closed" as SentOffer["state"] })];
const rowsOf = <T,>(rows: T[]) => ({ ok: true as const, total: rows.length, page: 1, pageSize: 25, rows });
function offers(over: Partial<Record<keyof OffersApi, unknown>> = {}): OffersApi {
  return {
    members: ok({ ok: true, project: { id: 3, name: "podium" }, members: ["Priya", "Dana", "Sam", "Alex", "Noor", "Mara", "Ola", "Kim"].map((name, i) => ({ id: i + 7, name })) }),
    offer: fail(409, "over-limit", "You have 20 offers waiting, the most allowed."),
    sent: ok({ ...rowsOf(SENT), limit: 20 }),
    inbox: ok(rowsOf(OFFERS)),
    detail: ok({ ok: true, offer: { ...OFFERS[0]!, body: "Retry **once**.\n\n- Read the error first.\n- Stop after the second failure.", resources: [{ name: "notes.md", description: "What the job logs", content: "exit 1: the job timed out" }], versionId: "v1" } }),
    accept: never,
    decline: never,
    block: never,
    withdraw: never,
    blocks: ok({ ok: true, blocked: [{ personId: 9, name: "Alex", at: NOW }] }),
    unblock: never,
    projects: ok({ projects: [{ id: 3, name: "podium" }, { id: 5, name: "garden-api" }] }),
    tags: ok({ ok: true, tags: [{ tag: "queue", count: 3 }, { tag: "web", count: 1 }] }),
    ...over,
  } as unknown as OffersApi;
}
const inbox = (shown: RegExp | string, after?: () => Promise<void>, over: Partial<Record<keyof OffersApi, unknown>> = {}, sent = false): Screen => {
  const api = offers(over);
  return page(() => <InboxPage api={api} rev={0} now={NOW} selected={null} sent={sent} />, shown, after);
};
const offerDialog = (shown: RegExp | string, after?: () => Promise<void>, over: Partial<Record<keyof OffersApi, unknown>> = {}): Screen => {
  const api = offers(over);
  return page(() => <OfferDialog api={api} memory={{ id: uid("3"), name: "prefer-tabs", version: "v1", projectId: 3, projectName: "podium" }} onClose={() => {}} onDone={() => {}} />, shown, after);
};
const openTags = async () => {
  fireEvent.click(await screen.findByTestId("inbox-tags-open"));
  await flush();
  fireEvent.focus(screen.getByRole("combobox"));
  await flush();
};

// ---- project requests ---------------------------------------------------------------------------------------------

const requestRow = (over: Partial<RequestRow> = {}): RequestRow => ({
  id: uid("4"), action: "update", projectId: 3, memoryId: uid("c"), name: "feedback_api-errors", requester: { id: 7, name: "Sam Okafor" }, mine: false, baseVersion: "v4", sourceMemory: null, targetMemory: null, linkKind: null, state: "open", stale: false,
  requestReason: "Errors now carry a request id.", decisionReason: null, createdAt: NOW - DAY, decidedAt: null, decidedBy: null, decidedByName: null, outcomeSeen: false, warnings: null,
  requestedByAgentName: null, decidedByAgentName: null, baseVersionNumber: 4, currentVersionNumber: 4, ...over,
});
const PENDING = [requestRow(), requestRow({ id: uid("5"), action: "remove", name: "reference_old-ports", stale: true, baseVersionNumber: 2, currentVersionNumber: 3, warnings: { address: 1, path: 1 } })];
const DECIDED = [
  requestRow({ state: "approved", decidedAt: NOW, decidedByName: "Priya Raman", decidedBy: "person:2" }),
  requestRow({ id: uid("5"), name: "reference_old-ports", state: "rejected", decidedAt: NOW, decidedByName: "Priya Raman", decidedByAgentName: "orchard-1", decisionReason: "Still in use." }),
  requestRow({ id: uid("6"), name: "reference_seed", state: "stale", decidedAt: NOW, decidedByName: null, decidedBy: "agent:x" }),
];
const requestList = (rows: RequestRow[], over: Partial<RequestList> = {}): RequestList => ({ ok: true, project: { id: 3, name: "garden-api" }, role: "maintainer", readOnly: false, counts: { pending: 2, decided: 3 }, total: rows.length, page: 1, pageSize: 50, rows, ...over });
const content = (body: string) => ({ type: "feedback", name: "feedback_api-errors", description: "What an error says", body, tags: [], resources: [] });
const requestDetail = (over: Partial<RequestDetail> = {}): RequestDetail => ({
  ok: true,
  request: requestRow(),
  project: { id: 3, name: "garden-api" },
  proposed: content("Every error says what went wrong.\nReturn a request id.\nThe seed is /home/sam/seed.sql."),
  base: null,
  current: { version: "v4", content: content("Every error says what went wrong.\nKeep it short.") },
  warnings: [{ kind: "path", value: "/home/sam/seed.sql", line: 3, field: "body" } as RequestDetail["warnings"][number]],
  canDecide: true,
  readOnly: false,
  reasons: { approve: null },
  deciders: [{ personId: 4, person: "Lee Tran", agent: null, may: true, why: "" }, { personId: 2, person: "Priya Raman", agent: "orchard-1", may: false, why: "the request came from their own session" }],
  log: [
    { t: NOW - DAY, outcome: "sent", action: "update", person: "Sam Okafor", agentName: "orchard-1", fromVersion: 4, toVersion: null, reason: null },
    { t: NOW, outcome: "stale", action: "update", person: null, agentName: null, fromVersion: 4, toVersion: 5, reason: null },
    { t: NOW, outcome: "rejected", action: "update", person: "Priya Raman", agentName: null, fromVersion: 4, toVersion: null, reason: "Take the path out." },
    { t: NOW, outcome: "approved", action: "update", person: "Priya Raman", agentName: null, fromVersion: 4, toVersion: 5, reason: null },
    { t: NOW, outcome: "withdrawn", action: "update", person: "Sam Okafor", agentName: null, fromVersion: 4, toVersion: null, reason: null },
  ],
  ...over,
});
const staleDetail = () => requestDetail({ request: requestRow({ stale: true, baseVersionNumber: 4, currentVersionNumber: 5 }), base: content("Every error says what went wrong."), currentBy: { name: "Priya Raman", t: NOW }, reasons: { approve: "out-of-date" }, deciders: [] });
function requests(over: Partial<Record<keyof RequestsApi, unknown>> = {}): RequestsApi {
  return {
    list: async (_id: number, q: { state?: string } = {}) => requestList(q.state === "decided" ? DECIDED : PENDING),
    maintained: async (q: { state: string }): Promise<MaintainedRequests> => {
      const rows = (q.state === "decided" ? DECIDED : PENDING).map((r) => ({ ...r, projectName: "garden-api" }));
      return { ok: true, projects: [{ id: 3, name: "garden-api" }], total: rows.length, page: 1, pageSize: 50, counts: { pending: 2, decided: 3 }, rows };
    },
    get: ok(requestDetail()),
    seen: ok({ ok: true }),
    warnings: ok({ ok: true, warnings: [], stale: false }),
    reading: ok({ ok: true }),
    send: fail(409, "secret-found", "The text holds what looks like a key."),
    approve: never,
    reject: never,
    withdraw: never,
    ask: never,
    withdrawAsk: never,
    ...over,
  } as unknown as RequestsApi;
}
const requestsPage = (shown: RegExp | string, after?: () => Promise<void>, over: Partial<Record<keyof RequestsApi, unknown>> = {}, props: { open?: string; admin?: boolean } = {}): Screen => {
  const api = requests(over);
  return page(() => <RequestsPage api={api} projectId={3} projectName="garden-api" meName="Lee Tran" meId={4} admin={!!props.admin} rev={0} now={NOW} open={props.open} leave={() => {}} />, shown, after);
};
const MINE = [
  requestRow({ mine: true }),
  requestRow({ id: uid("5"), name: "reference_old-ports", action: "remove", mine: true, stale: true, baseVersionNumber: 2, currentVersionNumber: 3 }),
  requestRow({ id: uid("6"), name: "reference_seed", action: "add", mine: true, state: "rejected", decidedAt: NOW, decidedByName: "Priya Raman", decisionReason: "Already there." }),
];
const memberList = (rows: RequestRow[]) => ({ list: ok(requestList(rows, { role: "member" })) });

// ---- the forms ----------------------------------------------------------------------------------------------------

const suggestMemory = { id: uid("c"), name: "feedback_api-errors", description: "What an error says", type: "feedback", body: "Every error says what went wrong.\nNever return a stack trace.", tags: [], version: "v4" };
const memories = {
  list: ok({ ok: true, total: 2, page: 1, pageSize: 100, sort: "changed", rows: [{ id: uid("7"), name: "reference_ports", description: "Which port each service takes" }, { id: uid("8"), name: "reference_seed", description: "Where the seed is" }] }),
  flag: never,
  clearFlags: never,
  clearMyFlag: never,
} as unknown as MemoriesApi;

let bump: () => void = () => {};
function Suggest({ api }: { api: RequestsApi }) {
  const [version, setVersion] = useState(4);
  bump = () => setVersion(5);
  return <SuggestChange requests={api} memories={memories} projectId={3} projectName="garden-api" memory={{ ...suggestMemory, version: `v${version}` }} versionNumber={version} latest={{ by: "Priya Raman", ago: "2 minutes ago" }} decides="Priya Raman and Sam Okafor decide" onSent={() => {}} />;
}
const suggest = (item: RegExp | null, shown: RegExp | string, after?: () => Promise<void>, over: Partial<Record<keyof RequestsApi, unknown>> = {}): Screen => {
  const api = requests(over);
  return {
    make: () => inPage(<Suggest api={api} />),
    act: async () => {
      await press("Suggest a change…");
      if (item) fireEvent.click(screen.getByRole("menuitem", { name: item }));
      await shows(shown);
      await after?.();
    },
  };
};
const WARNED = { warnings: ok({ ok: true, warnings: [{ kind: "address", value: "192.0.2.17", line: 2, field: "body" }], stale: false }) };
const submit = (shown: RegExp | string, after?: () => Promise<void>): Screen => {
  const api = requests();
  return page(() => <SubmitToProject requests={api} memory={{ id: uid("9"), name: "feedback_retry-once", body: "Retry a failed job once, then stop.", version: "v2", project: null }} projects={[{ id: 3, name: "garden-api" }, { id: 5, name: "orchard-site" }]} onClose={() => {}} onSent={() => {}} />, shown, after);
};
const pickProject = async () => {
  const box = screen.getByRole("combobox", { name: "Project" });
  fireEvent.click(box);
  await flush();
  fireEvent.keyDown(box, { key: "Enter" });
  // The warning check waits for the text to rest before it asks the server.
  await settle(300);
  await flush();
};

// ---- the project's own lines --------------------------------------------------------------------------------------

const projectState = (over: Partial<ProjectState> = {}): ProjectState => ({
  ok: true, project: { id: 5, name: "orchard-site" }, you: { member: true, maintainer: false, actsAsMaintainer: false, admin: false, canAsk: true, canSendRequests: true, canDecide: false },
  maintainers: { count: 2, names: ["Priya Raman", "Sam Okafor"] }, noMaintainer: false, requests: { pending: 3, mine: 1 }, held: 2, ask: { state: "none" }, limits: { flagsToHide: 3 }, ...over,
});
const stateLines = (s: ProjectState): ReactElement => (
  <div>
    <NoMaintainerBar state={s} />
    <div className="row2">
      <RequestsLink state={s} />
      <ProjectLogButton onOpen={() => {}} />
      <AskToMaintain api={requests()} state={s} onChanged={() => {}} />
    </div>
    <HeldLine held={s.held} />
  </div>
);
const projectLines = (s: ProjectState): Screen => page(() => stateLines(s), /Requests|Your requests/);

const line = (seq: number, over: object) => ({ seq, t: at(26, 14, seq), ...over });
const LOG: ProjectRecordRead = {
  ok: true, serverTime: NOW, project: "garden-api", total: 9, page: 1, pageSize: 25,
  rows: [
    line(1, { source: "alert", via: "join", groupId: 1, groupName: "Platform", personId: 9, personName: "Noor Haddad", byId: 9, byName: "Noor Haddad", gainedAt: NOW, reads: 3, memories: 2, head: "Noor Haddad joined, read 2 memories and left.", rest: "They added themselves to Platform on", text: "", active: true }),
    line(2, { source: "alert", via: "join", groupId: 1, groupName: "Platform", personId: 9, personName: "Alex Kim", byId: 9, byName: "Alex Kim", gainedAt: NOW, reads: 1, memories: 1, head: "Alex Kim joined, read 1 memory and left.", rest: "They added themselves to Platform on", text: "", active: false }),
    line(3, { source: "memory", act: "change", memoryId: uid("c"), personId: 4, personName: "Priya Raman", agentName: null, memoryName: "feedback_api-errors", memoryOpenable: true, version: 5 }),
    line(4, { source: "memory", act: "request", memoryId: uid("c"), personId: 4, personName: "Priya Raman", agentName: null, memoryName: "feedback_api-errors", memoryOpenable: true, request: { action: "update", outcome: "approved", fromVersion: 4, toVersion: 5, sender: "Sam Okafor", reason: null } }),
    line(5, { source: "memory", act: "request", memoryId: null, personId: 4, personName: "Priya Raman", agentName: "orchard-1", memoryName: "reference_ports", request: { action: "remove", outcome: "rejected", fromVersion: 2, toVersion: null, sender: "Sam Okafor", reason: "Still in use." } }),
    line(6, { source: "memory", act: "out-of-date", memoryId: null, personId: 4, personName: "Priya Raman", agentName: null, memoryName: "reference_seed", request: { action: "update", outcome: "stale", fromVersion: 6, toVersion: 7, sender: "Sam Okafor", reason: null } }),
    line(7, { source: "memory", act: "request", memoryId: null, personId: 7, personName: "Sam Okafor", agentName: null, memoryName: "reference_seed", request: { action: "update", outcome: "withdrawn", fromVersion: 6, toVersion: null, sender: "Sam Okafor", reason: null } }),
    line(8, { source: "membership", action: "person-added", groupId: 1, groupName: "Platform", personId: 7, personName: "Sam Okafor", byId: 9, byName: "Noor Haddad" }),
    line(9, { source: "access", kind: "maintainer-appointed", groupId: null, groupName: null, personId: 4, personName: "Priya Raman", byId: 9, byName: "Noor Haddad" }),
  ] as ProjectRecordRead["rows"],
  asks: {
    total: 4, page: 1, pageSize: 25,
    rows: (["asked", "appointed", "other-appointed", "withdrawn"] as const).map((outcome, i) => ({ id: i + 1, personId: 7, person: "Sam Okafor", askedAt: at(24, 9, i), endedAt: outcome === "asked" ? null : at(25, 9, i), outcome, madeWhenNoMaintainer: false })),
  },
};
const projectLog = (data: ProjectRecordRead, shown: RegExp | string): Screen => {
  const api = { record: ok(data) };
  return { make: () => <ProjectLogPage api={api} projectId={3} rev={0} back={{ href: "#/me/memories/project/3", label: "garden-api" }} />, act: () => shows(shown) };
};

const ENTRY = (id: number, over: object) => ({ id, t: at(26, 14, id), act: "open", memoryId: uid("c"), personId: 4, agentName: null, memoryName: "deploys", memoryOpenable: true, ...over });
const myLog: Screen = {
  make: () => {
    window.location.hash = "#/me/memories/log";
    const api = {
      overview: ok({ ok: true, projects: [], global: 1, trash: 0 }),
      log: ok({ ok: true, total: 3, page: 1, pageSize: 25, entries: [ENTRY(3, { act: "unflag", clearReason: "Fixed in build.yml." }), ENTRY(2, { agentName: "main", machine: "dev-laptop" }), ENTRY(1, { act: "delete", memoryName: "old-port", memoryOpenable: false })] }),
    } as unknown as MemoriesApi;
    return <MyMemoriesPage me={ME} brainOn api={api} requests={requests()} access={{ record: never }} rev={0} accessRev={0} now={NOW} />;
  },
  act: () => shows(/Fixed in build\.yml/),
  cleanup: () => {
    window.location.hash = "";
  },
};

// ---- an Admin reading a person's requests -------------------------------------------------------------------------

const HELD = "a held message in your Podium conversation between api-refactor and release-notes";
const read = (id: string, admin: string, live: boolean): RequestReadRecord => ({ id, requestId: "m1", admin, startedAt: at(26, 14, 2), lastSeenAt: NOW, live, until: NOW + 30_000, unseen: false, what: "message", from: "api-refactor", to: "release-notes", level: null, sessions: ["s-api", "s-notes"], doing: `reading ${HELD}`, did: `read ${HELD}` });
const READS = [read("r1", "Dana", true), read("r2", "Alex", true), read("r3", "Dana", false), read("r4", "Dana", false), read("r5", "Dana", false), read("r6", "Alex", false)];
function ReadsBody() {
  const reads = useRequestReads();
  return (
    <>
      <RequestReadNotes records={reads?.records ?? []} />
      <AdminReadingTag />
    </>
  );
}
const requestReadsScreen: Screen = {
  make: () => {
    const api = { me: ok(ME), requestReads: ok({ ok: true, serverTime: NOW, records: READS }), requestReadsSeen: never } as unknown as RespondApi;
    return (
      <RespondProvider flagsOn peersOn api={api}>
        <RequestReadsProvider rev={0}>
          <ReadsBody />
        </RequestReadsProvider>
      </RespondProvider>
    );
  },
  act: () => shows(/are reading/),
};

export const BRAIN_SCREENS: Record<string, Screen> = {
  "brain-reporters": page(() => <Reporters data={MANY} />, "build-box"),
  "brain-reporters-intro": page(() => <Reporters data={access([reporter({ on: false, effective: "off" })])} />, /off on all your machines/),
  "brain-reporters-admin-off": page(() => <Reporters data={access([reporter()], { on: false })} />, /turned the brain off/),
  "brain-reporters-indexing": page(() => <Reporters data={access([reporter()], { indexing: true })} />, /being re-indexed/),
  "brain-cell-note": page(() => <Reporters data={MANY} />, "build-box", () => press(/^Brain on build-box/)),
  "brain-cell-unread": { make: () => inPage(<BrainCell r={undefined} adminOn />) },
  "brain-settings": windowOn(access([memoryReporter()]), "set", /Left to do for memory mode/),
  "brain-settings-ask": windowOn(access([reporter()]), "set", /Sync its memory folders/, async () => {
    fireEvent.click(within(screen.getByRole("group", { name: "Sync its memory folders, on build-box" })).getByRole("button", { name: "Both ways" }));
    await flush();
  }),
  "brain-settings-refused": windowOn(access([reporter({ refused: true, option: null, on: false, effective: "off", version: "1.7.2" })]), "set", /To connect this machine again/),
  "brain-settings-not-allowed": windowOn(access([reporter({ option: "off", on: false, effective: "off" })]), "set", /has not allowed the brain/),
  "brain-status": windowOn(access([memoryReporter({ status: copyState({ waiting: 2, outbox: [{ name: "feedback_retry-once", kind: "save", at: at(26, 14, 1) }, { name: "reference_ports", kind: "request", at: at(26, 14, 2), project: "podium" }] }) })]), "status", /waiting to be sent/),
  "brain-status-offline": windowOn(access([memoryReporter({ state: "silent", lastSeenAt: at(25, 21, 10), status: copyState({ copy: { at: at(25, 21, 10), memories: 12 } }) })]), "status", /Not heard from since/),
  "brain-status-refused": windowOn(access([reporter({ refused: true, option: null, on: false, effective: "off", version: "1.7.2" })]), "status", /Podium refuses what it sends/),
  "brain-folders": windowOn(access([reporter({ syncDirection: "both" })]), "fold", /Before the first sync/, undefined, undefined, "moved"),
  "brain-folders-relink": windowOn(access([reporter({ syncDirection: "both" })]), "fold", /Before the first sync/, () => press("Re-link…")),
  "brain-folders-empty": windowOn(access([reporter({ syncDirection: "both" })]), "fold", "No folders yet", undefined, syncFake([])),
  "brain-folders-off": windowOn(access([reporter()]), "fold", /is Off on the Settings tab/),
  "brain-window-dirs": windowOn(access([reporter()]), "dirs", /further down this page/),
  "brain-own": windowOn(access([memoryReporter()]), "own", /Bring this machine's memory files/),
  "brain-own-asked": windowOn(access([memoryReporter({ importAsked: true })]), "own", /will list its memory files/),
  "brain-maintainer": windowOn(access([reporter()]), "maint", /Agent may act as maintainer/),
  "brain-maintainer-readonly": windowOn(access([reporter({ access: "read", canWrite: false })]), "maint", /What you chose here is kept/),
  "brain-dirs": dirs(rules(), "/notes/garden"),
  "brain-dirs-empty": dirs(rules({ rules: { total: 0, page: 1, pageSize: 25, rows: [] }, unruled: { total: 0, rows: [] } }), /No directory has been given a project/),
  "brain-dirs-error": dirs(rules(), "/notes/garden", async () => {
    await type(screen.getByLabelText("Its project"), "two words");
    await press("Name project");
  }),
  "brain-dirs-remove": dirs(rules(), "/notes/garden", () => press("Remove the project of /notes/garden")),
  "brain-paused": paused([pause], /Were the files deleted on purpose/),
  "brain-paused-ask": paused([pause], /Were the files deleted on purpose/, () => press(/^Yes, delete the/)),
  "brain-paused-empty": paused([], "No paused syncs"),
  "brain-conflicts": conflicts(CONFLICTS, /Choose what to keep/),
  "brain-conflicts-chosen": conflicts(CONFLICTS, /Choose what to keep/, async () => {
    await chooseForAll();
    fireEvent.click(screen.getAllByRole("button", { name: "Write it yourself" })[0]!);
    fireEvent.click(screen.getAllByRole("button", { name: "Write it yourself" })[1]!);
    await settle(80);
  }),
  "brain-conflicts-write": conflicts(CONFLICTS, /Choose what to keep/, async () => {
    for (const b of screen.getAllByRole("button", { name: "Write it yourself" })) fireEvent.click(b);
    await settle(80);
  }),
  "brain-conflicts-whole": conflicts(CONFLICTS, /Choose what to keep/, () => press("Edit the whole result")),
  "brain-conflicts-error": conflicts(CONFLICTS, /Choose what to keep/, async () => {
    await chooseForAll();
    await press("Save the result");
    await shows(/changed again/);
  }, { resolve: fail(409, "x", "The memory changed again while you were choosing.") }),
  "brain-conflicts-empty": conflicts([], "No conflicts"),
  "brain-inbox": inbox(/Written by another person/, () => shows("notes.md")),
  "brain-inbox-edit": inbox("notes.md", async () => {
    await press("Edit before saving");
    // The form takes the focus on the next frame.
    await settle(50);
    const box = screen.getByRole("combobox");
    await type(box, "Two Words!");
    fireEvent.keyDown(box, { key: "Enter" });
    await flush();
  }),
  "brain-inbox-tags": inbox("notes.md", openTags),
  "brain-inbox-empty": inbox("No offers", undefined, { inbox: ok(rowsOf([])) }),
  "brain-inbox-sent": inbox(/offers waiting at once/, undefined, {}, true),
  "brain-inbox-sent-empty": inbox("You have not offered any memories", undefined, { sent: ok({ ...rowsOf([]), limit: 20 }) }, true),
  "brain-offer-save": inbox("notes.md", async () => {
    fireEvent.click(await screen.findByTestId("inbox-save"));
    await flush();
    fireEvent.click(screen.getByTestId("save-to"));
    await flush();
  }),
  "brain-offer-decline": inbox("notes.md", async () => {
    fireEvent.click(await screen.findByTestId("inbox-decline"));
    await flush();
  }),
  "brain-offer-block": inbox("notes.md", async () => {
    fireEvent.click(await screen.findByTestId("inbox-block"));
    await flush();
  }),
  "brain-offer-blocked": inbox("notes.md", async () => {
    await press("Blocked senders");
    await shows("Alex");
  }),
  "brain-offer-dialog": offerDialog(/The member an offer goes to/, async () => {
    fireEvent.click(screen.getAllByTestId("offer-member")[0]!);
    await flush();
    fireEvent.click(screen.getByTestId("offer-send"));
    await shows(/Withdraw one in Inbox/);
  }),
  "brain-requests": requestsPage("reference_old-ports"),
  "brain-requests-decided": requestsPage("reference_old-ports", async () => {
    await press(/^Decided/);
    await shows("Rejected");
  }),
  "brain-requests-empty": requestsPage(/No requests are waiting/, undefined, { list: ok(requestList([])) }),
  "brain-requests-member": requestsPage("reference_seed", undefined, memberList(MINE)),
  "brain-requests-member-empty": requestsPage(/You have not sent a request/, undefined, memberList([])),
  "brain-requests-reader": requestsPage("reference_old-ports", undefined, { list: ok(requestList(PENDING, { role: "reader", readOnly: true })) }, { admin: true }),
  "brain-requests-confirm": requestsPage(/Read garden-api's requests\?/, undefined, { list: async () => { throw new RespondError(409, { error: "The maintainers are told while you read.", code: "confirm", project: { name: "garden-api" } }); } }, { admin: true }),
  "brain-requests-error": requestsPage(/did not answer/, undefined, { list: fail(500, "x", "The server did not answer.") }),
  "brain-requests-all": page(() => <RequestsAllPage api={requests()} meId={4} rev={0} />, "reference_old-ports"),
  "brain-request": requestsPage(/Who can decide this/, undefined, {}, { open: uid("4") }),
  "brain-request-stale": requestsPage(/This request is out of date/, () => press(/^Compare with/), { get: ok(staleDetail()) }, { open: uid("4") }),
  "brain-request-link": requestsPage(/What changes/, undefined, { get: ok(requestDetail({ request: requestRow({ action: "link", targetMemory: uid("7"), linkKind: "related" }), proposed: null, warnings: [], log: [] })) }, { open: uid("4") }),
  "brain-request-decided": requestsPage(/Still in use/, undefined, { get: ok(requestDetail({ request: DECIDED[1]!, warnings: [], deciders: [], log: [] })) }, { open: uid("4") }),
  "brain-request-reject": requestsPage(/Who can decide this/, async () => {
    await press("Reject…");
    await type(screen.getByLabelText("Reason (required)"), "N/A");
  }, {}, { open: uid("4") }),
  "brain-suggest-menu": suggest(null, "Update its text…"),
  "brain-suggest-update": suggest(/Update its text/, "Suggest an update", async () => {
    await settle(300);
    await shows("192.0.2.17");
  }, WARNED),
  "brain-suggest-behind": suggest(/Update its text/, "Suggest an update", async () => {
    await act(async () => bump());
    await flush();
  }),
  "brain-suggest-over": suggest(/Update its text/, "Suggest an update", () => type(screen.getByLabelText("Proposed text"), "a".repeat(10_001))),
  "brain-suggest-remove": suggest(/Remove it/, "Ask to remove this memory?"),
  "brain-suggest-link": suggest(/Link it/, "Link this memory to another", async () => {
    fireEvent.click(screen.getByRole("combobox", { name: "The other memory" }));
    await flush();
  }),
  "brain-submit": submit("Submit to a project"),
  "brain-submit-picked": submit("Submit to a project", pickProject),
  "brain-flag": page(() => <FlagDialog memories={memories} memory={{ id: uid("c"), name: "feedback_api-errors" }} told="Priya Raman and Sam Okafor are told" limit={3} onClose={() => {}} onDone={() => {}} />, "Flag this memory?"),
  "brain-clear-flag": page(() => <ClearFlagDialog memories={memories} memory={{ id: uid("c"), name: "feedback_api-errors" }} all onClose={() => {}} onDone={() => {}} />, /Clear the flags on/, async () => {
    await type(screen.getByLabelText("Reason (required)"), "fixed");
  }),
  "brain-project-member": projectLines(projectState()),
  "brain-project-asked": projectLines(projectState({ noMaintainer: true, ask: { state: "waiting", askedAt: NOW, waitingFor: "an Admin to appoint a maintainer", madeWhenNoMaintainer: true } })),
  "brain-project-admin": projectLines(projectState({ noMaintainer: true, you: { member: false, maintainer: false, actsAsMaintainer: false, admin: true, canAsk: false, canSendRequests: false, canDecide: false }, requests: { pending: 1 }, held: 0 })),
  "brain-project-log": projectLog(LOG, /Asks to maintain/),
  "brain-project-log-empty": projectLog({ ...LOG, total: 0, rows: [], asks: { total: 0, page: 1, pageSize: 25, rows: [] } }, "Nothing has happened yet"),
  "brain-my-log": myLog,
  "brain-request-reads": requestReadsScreen,
};
