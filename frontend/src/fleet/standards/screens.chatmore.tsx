// Screens the chatmore standards samples are cut from (#1356). See screens.tsx. They are the Chat page's parts that the chat screens do not reach:
// group channels and an Admin's read of one, pins and the right panel, threads, search, code blocks, the message editor and the delete confirmation.
// Each is the real component against a small fake server, with the data the component's own tests use. Times count from the harness clock (T0).
import { act, fireEvent, screen } from "@testing-library/react";
import { vi, type MockInstance } from "vitest";
import { FleetView } from "../FleetApp";
import { PinNotices } from "../PinNotices";
import { ChatMenu, dmMenu } from "../components/ChatMenu";
import { PinChooseDialog, UnpinDialog } from "../components/PinMemoryDialogs";
import { NoticeCorner } from "../components/NoticeCorner";
import { makeAgent, makeSession } from "../fixtures";
import { RespondError, type PeersApi, type RespondApi } from "../respondApi";
import { stateFrom } from "../testState";
import type { AdminRead, AdminReading, ChannelMessage, ChatApi, ChatOverview, DirectInfo, GroupChannelInfo, GroupChannelItem, GroupChannelLine, GroupChannelOther, GroupChannelReadNote, Party, PinItem, PinMemoryInfo, PinNoticeView } from "../chatData";
import type { SearchBody, SearchItem, SearchRoute } from "../chatSearch";
import type { RespondMe, SessionView } from "../types";
import type { Screen } from "./screens";

const T0 = Date.UTC(2026, 9, 12, 14, 30);
const MIN = 60_000;
const DAY = 86_400_000;
const ED: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };
const DANA: RespondMe = { enabled: true, signedIn: true, name: "Dana", id: 9, admin: true };
const ROOT: RespondMe = { enabled: true, signedIn: true, name: "Admin", id: null, admin: true };
const GID = 5;
const noop = () => {};
const flush = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (el: Element | null | undefined) => { if (!el) throw new Error("screen: nothing to click"); fireEvent.click(el); await flush(); };
const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const openRow = async (key: string) => click(document.querySelector(`[data-testid="chat-row-${key}"] .ch-row`));

let clock: MockInstance<() => number> | undefined;
let undo: Array<() => void> = [];
const stop = () => {
  clock?.mockRestore();
  for (const f of undo.splice(0).reverse()) f();
};
/** Gives every element a layout value jsdom does not have, until the screen's cleanup. */
function fake(proto: object, name: string, get: (this: HTMLElement) => unknown) {
  const was = Object.getOwnPropertyDescriptor(proto, name);
  Object.defineProperty(proto, name, { configurable: true, get, set: noop });
  undo.push(() => (was ? Object.defineProperty(proto, name, was) : delete (proto as Record<string, unknown>)[name]));
}

// ---- the messages ----------------------------------------------------------------------------------------------------
const cmsg = (id: string, text: string, over: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id, authorKind: "person", authorName: "Ed", authorRef: "Ed", text, createdAt: T0 - 60 * MIN, updatedAt: T0 - 60 * MIN, replyTo: null, issue: null, project: null, milestone: null, mine: true, mentions: [], editedAt: null, deletedAt: null, canChange: true, changeWhy: null, ...over,
});
const theirs = (id: string, name: string, text: string, over: Partial<ChannelMessage> = {}) => cmsg(id, text, { mine: false, authorName: name, authorRef: name, canChange: false, ...over });
const CODE = "The retry loop is here:\n```ts\nfor (let n = 0; n < 5; n++) {\n  await send(message);\n}\n```\n@Tester@ci-runner-01 run `npm test` with the token [redacted].";
const releaseMessages = (): ChannelMessage[] => [
  theirs("r1", "Maya", CODE, { replyCount: 2, lastReplyAt: T0 - 20 * MIN, pinned: { byId: 1, byName: "Ed", at: T0 - 30 * MIN, memory: "request", project: "podium" } }),
  cmsg("r2", "Capped at five tries.", { createdAt: T0 - 50 * MIN, replyTo: "r1", editedAt: T0 - 40 * MIN }),
  cmsg("r3", "", { createdAt: T0 - 30 * MIN, deletedAt: T0 - 20 * MIN, canChange: false }),
  theirs("r4", "Maya", "Thanks.", { createdAt: T0 - 10 * MIN }),
];

// ---- group channels --------------------------------------------------------------------------------------------------
const gch = (over: Partial<GroupChannelInfo> = {}): GroupChannelInfo => ({
  id: `gch:${GID}`, groupId: GID, name: "platform-team", thread: `gch:${GID}`, unread: 0, mentions: 0, paused: false, pausedByAdmin: null, pausedForEveryone: false, disconnected: false, disconnectedForEveryone: false,
  agents: [{ sessionId: "s-dash", name: "claude-dashboard", owner: "Ed", mine: true, active: true, live: true }],
  people: [{ name: "Ed", you: true }, { name: "Maya", you: false }, { name: "Sam", you: false }],
  can: { pause: true, disconnect: true, stopEveryone: false }, ...over,
});
const line = (id: number, t: number, action: GroupChannelLine["action"], person: string | null): GroupChannelItem => ({ kind: "line", line: { id, t, action, person, by: "Dana" } });
const gcItems = (): GroupChannelItem[] => [
  line(1, T0 - 3 * DAY, "added", "Sam"),
  line(2, T0 - 2 * DAY, "removed", "Boris"),
  line(3, T0 - 2 * DAY + MIN, "revoked", "Sam"),
  line(4, T0 - 2 * DAY + 2 * MIN, "restored", "Sam"),
  line(5, T0 - 2 * DAY + 3 * MIN, "renamed", null),
  line(6, T0 - DAY, "archived", null),
  line(7, T0 - DAY + MIN, "unarchived", null),
  { kind: "message", message: theirs("gm1", "Maya", "The release branch is cut.", { createdAt: T0 - 10 * MIN, pinned: { byId: 9, byName: "Dana", at: T0 - 9 * MIN, memory: "shared", people: 3 } }) },
  { kind: "message", message: cmsg("gm2", "Thanks, tagging rc1.", { createdAt: T0 - 5 * MIN }) },
];
const OTHERS: GroupChannelOther[] = [{ id: "gch:7", groupId: 7, name: "data-ml", members: 2, adminReading: [] }];
const reading = (admin: string): AdminReading => ({ admin, since: T0 - MIN, until: T0 + 30_000 });
const RECORD: AdminRead = { admin: "Alex", startedAt: T0 - 3_600_000, lastSeenAt: T0 - 3_500_000, kind: "read" };

// ---- pins ------------------------------------------------------------------------------------------------------------
const pin = (i: number, message: unknown, over: Partial<PinItem<unknown>> = {}): PinItem<unknown> => ({ messageId: `p${i}`, pinnedBy: { id: i === 1 ? 1 : 2, name: i === 1 ? "Ed" : "Maya" }, pinnedAt: T0 - i * MIN, message, ...over });
const PINS: PinItem<unknown>[] = [
  pin(1, { authorName: "Maya", mine: false, text: "The retry loop never backs off.", replyCount: 3 }, { memory: "request", project: "podium" }),
  pin(2, { authorName: "Sam", mine: false, text: "Staging restarts at 17:00." }, { memory: "memory", project: null }),
  pin(3, null),
];

// ---- the server ------------------------------------------------------------------------------------------------------
const ME: Party = { sessionId: "person:ed", name: "Ed", machine: "", reporterKey: "", kind: "person", live: true, status: null };
const TESTER: Party = { sessionId: "s-tester", name: "Tester", machine: "ci-runner-01", reporterKey: "k-ci", kind: "agent", live: true, status: "running" };
const DM: DirectInfo = { thread: "dm:person:ed|s-tester", a: ME, b: TESTER, owner: "Ed", messages: 1, lastAt: T0, state: "active", paused: false, canSend: { aToB: true, bToA: true }, roundTrips: { used: 0, cap: 0 }, ended: [], unread: 0, mentions: 0, hiddenAt: null };
const channelOf = (id: string, name: string, over: Partial<ChatOverview["channels"][number]> = {}): ChatOverview["channels"][number] => ({
  id, kind: id === "group" ? "group" : "public", name, description: "", link: null, openedBy: null, thread: id === "general" ? "public" : `public:${id}`, unread: 0, mentions: 0, messages: 4, paused: false, pausedForEveryone: false, disconnected: false,
  can: { pause: true, pauseEveryone: false, disconnect: true, removeAll: false, editDescription: false, removeChannel: false }, ...over,
});
const AGENTS: ChatOverview["agents"] = ["lead", "watcher", "shipped", "quiet"].map((name) => ({ sessionId: `s-${name}`, name, machine: "ed-mbp", reporterKey: "k-ed", address: `${name}@ed-mbp`, status: "running" as const, waitReason: null, peers: true }));

interface World { channels?: GroupChannelInfo[]; others?: GroupChannelOther[]; note?: GroupChannelReadNote; reads?: AdminRead[]; refuse?: boolean; admin?: boolean; person?: boolean; approvals?: number; pins?: number; hits?: boolean }

function api(w: World): ChatApi {
  const overview: ChatOverview = {
    enabled: true, serverTime: T0, me: { id: w.admin ? (w.person === false ? null : 9) : 1, name: w.admin ? "Dana" : "Ed", admin: !!w.admin, person: w.person !== false },
    settings: { maxChars: 20000, perMinute: 6, retainDays: 30, graceHours: 24, everyone: false },
    channels: [channelOf("general", "General", { unread: 0 }), channelOf("release", "release", { unread: 1, description: "Release planning and the go or no-go.", link: { kind: "milestone", ref: "v1.8" }, openedBy: "Maya" })],
    directs: [DM], agents: AGENTS, people: [{ name: "Ed", you: !w.admin }, { name: "Maya", you: false }], ...(w.approvals ? { approvals: w.approvals } : {}),
  };
  const items = w.pins === undefined ? PINS : PINS.slice(0, w.pins);
  const page = <M,>(messages: M[]) => ({ messages, older: null, total: messages.length });
  const found = (route: SearchRoute, body: SearchBody) => {
    const rows: Partial<Record<SearchRoute, SearchItem[]>> = {
      public: [{ id: "m1", audience: "public", thread: "public:release", at: T0 - 10 * MIN, pinned: false, authorKind: "person", author: "person:2", authorName: "Maya", text: "Does the retry loop also cover the offline outbox?", editedAt: T0 - 5 * MIN }],
      "group-channels": [{ id: "m2", audience: "gchannel", thread: `gch:${GID}`, at: T0 - 20 * MIN, pinned: true, authorKind: "person", author: "person:4", authorName: "Sam", text: "Root cause is the retry loop. See issue 1521.", editedAt: null }],
    };
    const all = w.hits === false ? [] : (rows[route] ?? []);
    return { ok: true as const, audience: "public" as const, items: all.slice(body.offset, body.offset + body.limit), total: all.length, offset: body.offset, limit: body.limit };
  };
  return {
    overview: async () => structuredClone(overview),
    concluded: async () => ({ ok: true as const, concluded: [] }),
    markRead: async () => ({ ok: true as const, unread: 0, mentions: 0 }),
    addresses: async () => ({ ok: true as const, addresses: [] }),
    groupChannels: async () => ({ ok: true as const, channels: structuredClone(w.channels ?? []), others: structuredClone(w.others ?? []) }),
    groupChannelMessages: async () => ({ ok: true as const, channel: `gch:${GID}`, items: gcItems(), older: "cur-1", adminReads: w.reads ?? [] }),
    groupChannelReads: async () => ({ ok: true as const, adminReads: w.reads ?? [] }),
    readGroupChannel: async () => ({ ok: true as const, channel: "gch:7", items: gcItems(), older: null, adminReads: w.reads ?? [], read: w.note ?? null }),
    readingGroupChannel: async () => ({ ok: true as const }),
    removeGroupChannelAgent: async () => ({ ok: true as const }),
    channelMessages: async (channel: string) => ({ ok: true as const, channel, ...page(releaseMessages()), older: "cur-1", total: 60 }),
    readingChannel: async () => ({ ok: true as const }),
    channelThread: async () => ({ ok: true as const, root: releaseMessages()[0]!, ...page([theirs("t1", "Sam", "Only on reconnect.", { threadOf: "r1" }), cmsg("t2", "I will add a test.", { threadOf: "r1", createdAt: T0 - 20 * MIN })]), older: "cur-t", total: 60 }),
    editChannelMessage: async () => { throw new RespondError(409, { ok: false, error: "Podium has already sent this message, so it can no longer be changed." }); },
    deleteChannelMessage: async () => { throw new RespondError(409, { ok: false, error: "This message is pinned, so it cannot be removed. Unpin it first." }); },
    pinStrip: async () => ({ ok: true as const, items: structuredClone(items.slice(0, 3)), total: items.length ? 30 : 0 }),
    pins: async () => ({ ok: true as const, items: structuredClone(items), total: items.length ? 30 : 0 }),
    search: async (route: SearchRoute, body: SearchBody) => found(route, body),
    searchReading: async (ids: number[]) => ({ ok: true as const, channels: ids }),
  } as unknown as ChatApi;
}

const respondApi = (me: RespondMe) => ({ me: async () => me, signIn: vi.fn(), signOut: vi.fn(), ask: vi.fn(), answer: vi.fn(), message: vi.fn(), discard: vi.fn() }) as unknown as RespondApi;
const peersApi = () => ({ read: async () => ({ enabled: true, owner: "Ed", requests: [], reporters: [], rights: [], serverTime: T0, serverStartedAt: 0, defaults: { trust: false, onRequest: "ask", newSend: "ask", limits: {} }, limits: { server: {}, effective: {} } }), setRight: vi.fn(), setDefaults: vi.fn(), answer: vi.fn() }) as unknown as PeersApi;

/** One session of each state a row of People and agents takes a color from. */
const sessions = (): SessionView[] => {
  const base = { lastSeenAt: T0, owner: "Ed", ownerId: 1, machine: { name: "ed-mbp", id: "m1", os: "macOS 26.1" } };
  return [
    makeSession({ ...base, id: "s-dash", name: "claude-dashboard", status: "running" }),
    makeSession({ ...base, id: "s-lead", name: "lead", status: "running", agents: [makeAgent({ id: "a", status: "running" })] }),
    makeSession({ ...base, id: "s-watcher", name: "watcher", status: "waiting", waitReason: null, background: { tasks: [], wakeAt: null } }),
    makeSession({ ...base, id: "s-shipped", name: "shipped", status: "done" }),
    makeSession({ ...base, id: "s-quiet", name: "quiet", status: "stale" }),
  ];
};

function chat(w: World, me: RespondMe, after: (b: HTMLElement) => Promise<void> = async () => {}, setup: () => void = noop): Screen {
  return {
    make: () => {
      clock = vi.spyOn(Date, "now").mockReturnValue(T0);
      window.location.hash = "#/chat";
      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ entries: [], since: T0, live: true, enabled: true, serverTime: T0 }) })));
      setup();
      return <FleetView chat respondApi={respondApi(me)} peersApi={peersApi()} chatApi={api(w)} state={stateFrom({ sessions: sessions(), features: { "activity-feed": true, "peer-messaging": true } })} />;
    },
    act: async (b) => { await flush(); await after(b); await flush(); },
    cleanup: stop,
  };
}

const openRelease = () => openRow("c:release");
const openGch = () => openRow(`g:${GID}`);
/** The nth message of the open thread, from the first. */
const message = (n: number) => document.querySelectorAll('.ch-thread [data-testid="chat-message"]')[n]!;
const menuOn = async (n: number) => { fireEvent.contextMenu(message(n)); await flush(); };
const choose = async (name: RegExp) => click(screen.getByRole("menuitem", { name }));
const members = async () => click(byId("chat-members-toggle"));
const tabTo = async (name: RegExp) => click(screen.getByRole("tab", { name }));
const searchFor = async (words: string) => {
  const box = byId("chat-search") as HTMLInputElement;
  fireEvent.change(box, { target: { value: words } });
  fireEvent.keyDown(box, { key: "Enter" });
  await tick(300);
  await flush();
};
/** Picks a conversation in the search's filter by its name. */
const filterBy = async (name: string) => {
  const box = screen.getByRole("combobox", { name: "Conversation" });
  fireEvent.click(box);
  fireEvent.change(box, { target: { value: name } });
  await click(document.querySelector('.mm-combo [role="option"]'));
  await tick(300);
  await flush();
};
const clipboard = () => {
  const was = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
  undo.push(() => (was ? Object.defineProperty(navigator, "clipboard", was) : delete (navigator as unknown as Record<string, unknown>)["clipboard"]));
};
/** A list scrolled well above its newest message, so Newest messages shows. */
const scrolledUp = async () => {
  fake(HTMLElement.prototype, "scrollHeight", () => 2000);
  fake(HTMLElement.prototype, "clientHeight", () => 400);
  fireEvent.scroll(document.querySelector(".ch-body")!);
  await flush();
};
/** A tab row too narrow for its tabs, so the arrows show. */
const narrowTabs = () => {
  fake(HTMLElement.prototype, "scrollWidth", function () { return this.classList.contains("pn-tabs") ? 400 : 0; });
  fake(HTMLElement.prototype, "clientWidth", function () { return this.classList.contains("pn-tabs") ? 200 : 0; });
};

const G: World = { channels: [gch()] };
const HELD: World = { channels: [gch({ paused: true, disconnected: true, pausedForEveryone: true, disconnectedForEveryone: true, adminReading: [reading("Dana")] })], reads: [RECORD] };
const OTHER: World = { admin: true, others: OTHERS, channels: [], reads: [RECORD] };
const otherRead = (note: Partial<GroupChannelReadNote>): World => ({ ...OTHER, note: { channel: "gch:7", told: 2, sole: false, empty: false, unreachable: false, ...note } as GroupChannelReadNote });
const readOther = async () => { await openRow("g:7"); await click(byId("chat-group-read-as-admin")); await click(byId("chat-group-confirm-read")); };

const INFO = (over: Partial<PinMemoryInfo> = {}): PinMemoryInfo => ({ ok: true, holds: "personal", project: null, maintainer: false, shared: false, counts: { versions: 3, resources: 1, links: 2, references: 0 }, related: true, pinnedBy: { id: 1, name: "Ed" }, ...over });
function dialog(node: React.ReactElement): Screen {
  return {
    make: () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, projects: [{ id: 1, name: "podium", maintainer: true }, { id: 2, name: "infra", maintainer: false }] }), { status: 200 })));
      return <div className="podium">{node}</div>;
    },
    act: flush,
  };
}
const unpinScreen = (info: PinMemoryInfo, mine: boolean, error: string | null = null) => dialog(<UnpinDialog info={info} where="release" pinnedBy={info.pinnedBy.name} mine={mine} busy={false} error={error} onUnpin={noop} onClose={noop} />);

const notice = (id: number, severity: "warning" | "info", text: string): PinNoticeView => ({ id, thread: "group", messageId: `m${id}`, where: "My group", byName: "Dana", byAdmin: severity === "warning", yours: severity === "warning", severity, text, at: T0 - id * MIN });

export const CHATMORE_SCREENS: Record<string, Screen> = {
  // the thread's own parts
  "chatmore-code": chat({}, ED, openRelease),
  "chatmore-copied": chat({}, ED, async () => { await openRelease(); await click(document.querySelector(".ch-copy")); }, clipboard),
  "chatmore-copy-manual": chat({}, ED, async () => { await openRelease(); await click(document.querySelector(".ch-copy")); }),
  "chatmore-scrolled": chat({}, ED, async () => { await openRelease(); await scrolledUp(); }),
  "chatmore-own-menu": chat({}, ED, async () => { await openRelease(); await menuOn(1); }),
  "chatmore-editing": chat({}, ED, async () => { await openRelease(); await menuOn(1); await choose(/^Edit message/); }),
  "chatmore-edit-refused": chat({}, ED, async () => {
    await openRelease();
    await menuOn(1);
    await choose(/^Edit message/);
    const box = screen.getByRole("textbox", { name: "Edit your message" });
    fireEvent.change(box, { target: { value: "Capped at three tries." } });
    fireEvent.keyDown(box, { key: "Enter" });
    await flush();
  }),
  "chatmore-delete": chat({}, ED, async () => { await openRelease(); await menuOn(1); await choose(/^Delete message/); }),
  "chatmore-delete-refused": chat({}, ED, async () => {
    await openRelease();
    await menuOn(1);
    await choose(/^Delete message/);
    await click(screen.getByRole("button", { name: "Delete message" }));
  }),
  "chatmore-menu-note": { make: () => (<div className="podium"><ChatMenu spec={dmMenu(DM, false)} onPick={noop} onClose={noop} /></div>) },
  // the sidebar
  "chatmore-sidebar": chat({ channels: [gch({ unread: 2 }), gch({ id: "gch:6", groupId: 6, name: "design", paused: true })], approvals: 2 }, ED),
  "chatmore-sidebar-admin": chat({ admin: true, others: [...OTHERS, { id: "gch:8", groupId: 8, name: "security", members: 4, adminReading: [reading("Alex")] }] }, DANA),
  "chatmore-sidebar-secret": chat({ admin: true, person: false, others: OTHERS }, ROOT),
  "chatmore-menu-up": chat({}, ED, async () => { await click(screen.getByRole("button", { name: "Actions for lead" })); }, () => {
    // Restored by descriptor: assigning the inherited method back would leave an own property that hides a later stub on Element.
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
    HTMLElement.prototype.getBoundingClientRect = function () {
      const [top, height] = this.classList.contains("ch-side") ? [0, 600] : this.classList.contains("ch-item") ? [560, 40] : this.classList.contains("ch-menu") ? [600, 80] : [0, 0];
      return { top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    };
    undo.push(() => (was ? Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", was) : delete (HTMLElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect));
  }),
  // group channels
  "chatmore-gch": chat(G, ED, openGch),
  "chatmore-gch-held": chat(HELD, ED, openGch),
  "chatmore-gch-members": chat(G, ED, async () => { await openGch(); await members(); await click(byId("chat-group-add-agents")); }),
  "chatmore-gch-members-public": chat({}, ED, async () => { await openRelease(); await members(); }),
  "chatmore-members-none": chat(G, ED, async (b) => {
    await openGch();
    await members();
    fireEvent.change(b.querySelector('.ch-mem input[type="search"]')!, { target: { value: "nobody" } });
  }),
  "chatmore-before-read": chat(OTHER, DANA, async () => openRow("g:7")),
  "chatmore-before-read-secret": chat({ ...OTHER, person: false }, ROOT, async () => openRow("g:7")),
  "chatmore-warning": chat(OTHER, DANA, async () => { await openRow("g:7"); await click(byId("chat-group-read-as-admin")); }),
  "chatmore-reading": chat(otherRead({}), DANA, readOther),
  "chatmore-reading-sole": chat(otherRead({ sole: true }), DANA, readOther),
  "chatmore-reading-empty": chat(otherRead({ empty: true, told: 0 }), DANA, readOther),
  // pins and the right panel
  "chatmore-pinned": chat(G, ED, async () => { await openGch(); await members(); await tabTo(/^Pinned/); }),
  "chatmore-pinned-none": chat({ ...G, pins: 0 }, ED, async () => { await openGch(); await members(); await tabTo(/^Pinned/); }),
  "chatmore-thread": chat({}, ED, async () => { await openRelease(); await click(byId("chat-reply-count")); }),
  "chatmore-thread-none": chat({}, ED, async () => { await openRelease(); await members(); await tabTo(/^Thread/); }),
  "chatmore-tabs-narrow": chat({}, ED, async () => { await openRelease(); await members(); }, narrowTabs),
  "chatmore-pin-choose": dialog(<PinChooseDialog where="release" busy={false} error={null} onPin={noop} onClose={noop} />),
  "chatmore-pin-choose-refused": dialog(<PinChooseDialog where="release" busy={false} error="This message is no longer here." onPin={noop} onClose={noop} />),
  "chatmore-unpin-own": unpinScreen(INFO(), true),
  "chatmore-unpin-project": unpinScreen(INFO({ holds: "project", project: "podium", maintainer: false }), true, "Could not unpin the message. It is still pinned."),
  "chatmore-unpin-maintainer": unpinScreen(INFO({ holds: "project", project: "podium", maintainer: true }), true),
  "chatmore-unpin-other": unpinScreen(INFO({ pinnedBy: { id: 2, name: "Maya" }, counts: null }), false),
  "chatmore-pin-notices": {
    make: () => {
      clock = vi.spyOn(Date, "now").mockReturnValue(T0);
      const notices = [notice(1, "warning", "Dana (an Admin) removed your pin of a message in My group."), notice(2, "info", "Maya removed their pin of a message in release.")];
      const a = { pinNotices: async () => ({ ok: true as const, serverTime: T0, total: 2, notices }), acknowledgePinNotice: async () => ({ ok: true as const }) } as unknown as ChatApi;
      return <div className="podium"><PinNotices api={a} on rev={0} /><NoticeCorner /></div>;
    },
    act: flush,
    cleanup: stop,
  },
  // search
  "chatmore-search-start": chat(G, ED, async () => searchFor("")),
  "chatmore-search": chat(G, ED, async () => searchFor("retry loop")),
  "chatmore-search-filtered": chat(G, ED, async () => { await searchFor("retry loop"); await filterBy("release"); }),
  "chatmore-search-suggest": chat(G, ED, async () => {
    await searchFor("retry");
    fireEvent.click(screen.getByRole("combobox", { name: "Conversation" }));
    await flush();
  }),
  "chatmore-search-none": chat({ ...G, hits: false }, ED, async () => { await searchFor("zebra"); await filterBy("release"); }),
  "chatmore-search-pick": chat(OTHER, DANA, async () => { await searchFor("retry"); await filterBy("data-ml"); }),
  "chatmore-search-warning": chat(OTHER, DANA, async () => { await searchFor("retry"); await filterBy("data-ml"); await click(byId("chat-search-ask")); }),
  "chatmore-search-reading": chat(OTHER, DANA, async () => {
    await searchFor("retry");
    await filterBy("data-ml");
    await click(byId("chat-search-ask"));
    await click(byId("chat-group-confirm-read"));
    await tick(300);
  }),
  "chatmore-search-secret": chat({ admin: true, person: false, others: OTHERS }, ROOT, async () => searchFor("retry")),
};
