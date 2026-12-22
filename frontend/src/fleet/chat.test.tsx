// Chat (#1034, mockup/podium-chat.html): the sidebar, the thread, the box and its `@` combobox, the menus and their confirmations,
// what another person sees, and that the page reads again on the console's `chat` signal, against a fake server that keeps
// what it is told.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import axe from "axe-core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, fireEvent, cleanup, act, within, waitFor } from "@testing-library/react";
import { chatThreadHash } from "../route";
import { FleetView } from "./FleetApp";
import { PAGE_INFO } from "./pageInfo";
import { makeAgent, makeSession } from "./fixtures";
import { stateFrom } from "./testState";
import { fleetReducer, LEAVE_MS } from "./store";
import { RespondError, type PeersApi, type RequestReadRecord, type RespondApi } from "./respondApi";
import { messageParts, onDay } from "./chatData";
import type { GroupChannelInfo, GroupChannelOther, GroupChannelReadNote, GroupChannelItem, GroupChannelLine, Address, AdminRead, ChannelLink, Concluded,ConversationInfo, ConversationMemberInput, ConversationMessage, DirectTarget, ChatApi, Cross, ChatOverview, ChannelMessage, DirectInfo, DirectMessage, DirectPageRead, GoneRead, Party, PinItem, PinMark, PinMemoryInfo, PinNoticeView, ThreadPageRead } from "./chatData";
import type { RespondMe } from "./types";
import type { SearchBody, SearchItem, SearchRoute } from "./chatSearch";

// A pass-through, so a test can count how many messages the thread parsed (#1311).
vi.mock("./chatData", async (orig) => {
  const m = await orig<typeof import("./chatData")>();
  return { ...m, messageParts: vi.fn(m.messageParts) };
});

const ED: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };
const OUT: RespondMe = { enabled: true, signedIn: false, name: null, id: null, admin: false };
const ROOT: RespondMe = { enabled: true, signedIn: true, name: "Admin", id: null, admin: true };
const T0 = new Date(2026, 9, 12, 14, 30).getTime();

const agent = (sessionId: string, name: string, machine = "ed-mbp", over: Partial<Party> = {}): Party => ({ sessionId, name, machine, reporterKey: `k-${machine}`, kind: "agent", live: true, status: "running", ...over });
const ME: Party = { sessionId: "person:ed", name: "Ed", machine: "", reporterKey: "", kind: "person", live: true, status: null };
const DASH = agent("s-dash", "claude-dashboard");
const TESTER = agent("s-tester", "Tester", "ci-runner-01", { status: "waiting" });
const NOTES = agent("s-notes", "infra-notes");

const direct = (a: Party, b: Party, over: Partial<DirectInfo> = {}): DirectInfo => ({
  thread: `dm:${a.sessionId}|${b.sessionId}`,
  a,
  b,
  owner: "Ed",
  messages: 6,
  lastAt: T0,
  state: "active",
  paused: false,
  canSend: { aToB: true, bToA: true },
  roundTrips: { used: 3, cap: 10 },
  ended: [],
  unread: 0,
  mentions: 0,
  hiddenAt: null,
  ...over,
});

const channelOf = (id: string, over: Partial<ChatOverview["channels"][number]> = {}): ChatOverview["channels"][number] => ({
  id,
  kind: id === "group" ? "group" : "public",
  name: id === "general" ? "General" : id === "group" ? "My group" : id,
  description: "",
  link: null,
  openedBy: null,
  thread: id === "general" ? "public" : id === "group" ? "group:ed" : `public:${id}`,
  unread: 0,
  mentions: 0,
  messages: 3,
  paused: false,
  pausedForEveryone: false,
  disconnected: false,
  can: id === "general" ? { pause: true, pauseEveryone: false, disconnect: true, removeAll: false, editDescription: false, removeChannel: false } : { pause: true, pauseEveryone: false, disconnect: true, removeAll: true, editDescription: false, removeChannel: false },
  ...over,
});

const cmsg = (id: string, text: string, over: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id,
  authorKind: "person",
  authorName: "Ed",
  authorRef: "Ed",
  text,
  createdAt: T0 - 600_000,
  updatedAt: T0 - 600_000,
  replyTo: null,
  issue: null,
  project: null,
  milestone: null,
  mine: true,
  mentions: [],
  ...over,
});

const dmsg = (id: string, from: Party, to: Party, text: string, over: Partial<DirectMessage> = {}): DirectMessage => ({
  id,
  author: from.kind === "person" ? "person" : "agent",
  from: { kind: from.kind, sessionId: from.sessionId, personId: from.kind === "person" ? (from.name === "Ed" ? 1 : 2) : null, name: from.name, machine: from.machine },
  to: [{ sessionId: to.sessionId, name: to.name, machine: to.machine, state: "delivered", why: null }],
  text,
  sentAt: T0 - 500_000,
  state: "delivered",
  stateAt: T0 - 490_000,
  why: null,
  approved: false,
  ...over,
});

const BOOK: Address[] = [
  { typed: "claude-dashboard@ed-mbp", label: "Orchestrator", role: "orchestrator", sessionId: "s-dash" },
  { typed: "Tester@ci-runner-01", label: "Orchestrator", role: "orchestrator", sessionId: "s-tester" },
  { typed: "Tester@build-pi", label: "Orchestrator", role: "orchestrator", sessionId: "s-tester2" },
  { typed: "My Agent@ed-mbp", label: "Orchestrator", role: "orchestrator", sessionId: "s-spaced" },
  { typed: "Maya@console", label: "Person", role: "person", sessionId: null },
  { typed: "group", label: "Everyone in My group", role: "group", sessionId: null, disabled: true, why: "Off. An Admin turns it on in Admin > Settings." },
  { typed: "everyone", label: "Everyone signed in", role: "everyone", sessionId: null, disabled: true, why: "Off. An Admin turns it on in Admin > Settings." },
];

interface Fake {
  overview: ChatOverview;
  /** What was concluded because an agent in a Direct Message ended (#1283); none by default. */
  concluded?: Concluded[];
  channels: Record<string, { messages: ChannelMessage[]; older?: string | null }>;
  dms: Record<string, { messages: DirectMessage[]; older?: string | null; total?: number }>;
  postError?: RespondError | Error;
  /** What an Admin who picked a person is answered with, by that person's name. */
  owners?: Record<string, Partial<ChatOverview>>;
  /** What the thread reads answer as an Admin's record, by the thread's key. */
  reads?: Record<string, AdminRead[]>;
  /** Who the New direct message picker offers. */
  targets?: DirectTarget[];
  /** The messages of each conversation of people and agents (#1278). */
  convoMessages: Record<string, ConversationMessage[]>;
  /** The group channels the viewer is in (#1492), and the items (messages and lines) of each, by its group id. */
  groupChannels: GroupChannelInfo[];
  gcItems: Record<number, GroupChannelItem[]>;
  /** The group channels an Admin is not in (#1490), the records of reads a member's page carries, and what an Admin's read answers of who was told. */
  gcOthers?: GroupChannelOther[];
  gcReads?: AdminRead[];
  gcNote?: GroupChannelReadNote | null;
  /** The pins of each conversation (#1036), newest last, by the conversation's own path (`/channels/general`, `/dm/a/b`, `/conversations/<id>`, `/group-channels/<n>`). */
  pins?: Record<string, { messageId: string; byId: number; byName: string; at: number; memory?: PinItem<unknown>["memory"]; project?: string | null; people?: number | null }[]>;
  /** A refusal the next pin or unpin answers with. */
  pinError?: RespondError;
  pinMemory?: PinMemoryInfo;
  /** The notices of a pin removed the person is owed. */
  pinNotices?: PinNoticeView[];
  /** What each search route holds (#1036), and a refusal by route. */
  found?: Partial<Record<SearchRoute, SearchItem[]>>;
  searchError?: Partial<Record<SearchRoute, RespondError>>;
  /** The threads (#1608), by the id of the root: the root as the main chat shows it, the newest page of replies, the page `before` asks for, and a refusal. A reply a test posts is added to its thread, never to the main chat. */
  threads?: Record<string, { root: ChannelMessage | DirectMessage | ConversationMessage; replies: (ChannelMessage | DirectMessage | ConversationMessage)[]; earlier?: (ChannelMessage | DirectMessage | ConversationMessage)[]; older?: string | null; total?: number; error?: RespondError }>;
}

/** The messages a pin path names, as the fake keeps them, so a pin marks the message the next read answers. */
function messagesAt(w: Fake, place: string): { id: string; pinned?: PinMark | null }[] {
  const [, kind, a, b] = place.split("/").map(decodeURIComponent);
  if (kind === "channels") return w.channels[a!]?.messages ?? [];
  if (kind === "dm") return w.dms[`${a}|${b}`]?.messages ?? [];
  if (kind === "conversations") return w.convoMessages[a!] ?? [];
  if (kind === "group-channels") return (w.gcItems[Number(a)] ?? []).flatMap((i) => (i.kind === "message" ? [i.message] : []));
  return [];
}

/** The fake's pins as the server answers them: newest first, each with its message. */
function pinItems(w: Fake, place: string): PinItem<unknown>[] {
  const all = messagesAt(w, place);
  return [...(w.pins?.[place] ?? [])].reverse().map((p) => ({ messageId: p.messageId, pinnedBy: { id: p.byId, name: p.byName }, pinnedAt: p.at, memory: p.memory, project: p.project, people: p.people, message: structuredClone(all.find((m) => m.id === p.messageId) ?? null) }));
}

function world(over: Partial<Fake> = {}): Fake {
  const d1 = direct(DASH, TESTER, { unread: 2 });
  const d2 = direct(ME, NOTES, { messages: 2, thread: "dm:person:ed|s-notes" });
  const d3 = direct(DASH, NOTES, { state: "paused", paused: true, messages: 1 });
  return {
    convoMessages: {},
    groupChannels: [],
    gcItems: {},
    overview: {
      enabled: true,
      serverTime: T0,
      me: { id: 1, name: "Ed", admin: false, person: true },
      settings: { maxChars: 20000, perMinute: 6, retainDays: 30, graceHours: 24, everyone: false },
      channels: [channelOf("general"), channelOf("group", { mentions: 1, messages: 2 })],
      directs: [d1, d2, d3],
      agents: [
        { sessionId: "s-dash", name: "claude-dashboard", machine: "ed-mbp", reporterKey: "k-ed-mbp", address: "claude-dashboard@ed-mbp", status: "running", waitReason: null, peers: true },
        { sessionId: "s-tester", name: "Tester", machine: "ci-runner-01", reporterKey: "k-ci-runner-01", address: "Tester@ci-runner-01", status: "waiting", waitReason: "input", peers: true },
        { sessionId: "s-notes", name: "infra-notes", machine: "ed-mbp", reporterKey: "k-ed-mbp", address: "infra-notes@ed-mbp", status: "waiting", waitReason: "permission", peers: true },
      ],
      people: [{ name: "Ed", you: true }, { name: "Maya", you: false }],
    },
    channels: {
      general: { messages: [cmsg("g1", "Heads up: staging restarts at 17:00.", { mine: false, authorName: "Maya", authorRef: "Maya" }), cmsg("g2", "Thanks.")] },
      group: {
        messages: [
          cmsg("q1", "run the tests @Tester@ci-runner-01", { mentions: [{ typed: "Tester@ci-runner-01", sessionId: "s-tester", state: "waiting", why: null, stateAt: T0 }] }),
          cmsg("q2", "On it.", { mine: false, authorKind: "orchestrator", authorName: "Tester", authorRef: "s-tester", replyTo: "q1" }),
          cmsg("q3", "hold this @claude-dashboard@ed-mbp", { mentions: [{ typed: "claude-dashboard@ed-mbp", sessionId: "s-dash", state: "held", why: "My group is paused", stateAt: T0 }] }),
        ],
      },
    },
    dms: {
      "s-dash|s-tester": {
        messages: [
          dmsg("m1", DASH, TESTER, "Please run the tests.\nReport each failure."),
          dmsg("m2", TESTER, DASH, '2 failed. <img src=x onerror="alert(1)"> The token is [redacted].'),
          dmsg("m3", ME, TESTER, "Also Debian 12.", { state: "queued" }),
        ],
        total: 6,
        older: "cur-1",
      },
      "person:ed|s-notes": { messages: [dmsg("n1", ME, NOTES, "Add the install steps.")], total: 2 },
      "s-dash|s-notes": { messages: [dmsg("p1", DASH, NOTES, "Here are the units.", { state: "ready" })], total: 1 },
    },
    ...over,
  };
}

/** A fake server that keeps what it is told, as the real one would. */
function fakeChat(w: Fake = world()) {
  const pageOf = (key: string, before: string | null): DirectPageRead => {
    const t = w.dms[key]!;
    const all = [...w.overview.directs, ...Object.values(w.owners ?? {}).flatMap((o) => o.directs ?? [])];
    const d = all.find((x) => [x.a.sessionId, x.b.sessionId].sort().join("|") === key.split("|").sort().join("|"))!;
    return {
      ok: true,
      thread: d.thread,
      a: d.a,
      b: d.b,
      messages: before ? [dmsg("old1", DASH, TESTER, "An older message.", { sentAt: T0 - 900_000 })] : structuredClone(t.messages),
      older: before ? null : (t.older ?? null),
      total: t.total ?? t.messages.length,
      ended: d.ended,
      owner: d.owner,
      paused: d.paused,
      roundTrips: d.roundTrips,
      cross: d.cross ?? null,
      pausedBy: d.pausedBy ?? null,
      pausedByAdmin: d.pausedByAdmin ?? null,
      ...(w.reads?.[key] ? { adminReads: structuredClone(w.reads[key]) } : {}),
    };
  };
  /** One page of a thread as the server answers it. A root nothing holds is the server's 404. */
  const threadPage = (id: string, before: string | null | undefined) => {
    const t = w.threads?.[id];
    if (!t) throw new RespondError(404, { ok: false, error: "There is no such message to start a thread on in this place.", code: "thread-not-found" });
    if (t.error) throw t.error;
    return { ok: true as const, root: structuredClone(t.root), messages: structuredClone(before ? (t.earlier ?? []) : t.replies), older: before ? null : (t.older ?? null), total: t.total ?? t.replies.length + (t.earlier?.length ?? 0) };
  };
  /** A reply posted with `threadOf`: it joins its thread, the root's count goes up, and the main chat is not touched. */
  const reply = (threadOf: string, m: ChannelMessage | DirectMessage | ConversationMessage) => {
    const t = w.threads![threadOf]!;
    t.replies = [...t.replies, m];
    t.root.replyCount = t.replies.length;
    t.root.lastReplyAt = T0;
    return m;
  };
  const api = {
    concluded: vi.fn(async () => ({ ok: true as const, concluded: structuredClone(w.concluded ?? []) })),
    dismissConcluded: vi.fn(async (id: string) => {
      w.concluded = (w.concluded ?? []).filter((c) => c.id !== id);
      return { ok: true as const };
    }),
    overview: vi.fn(async (owner?: string | null) => structuredClone(owner && w.owners?.[owner] ? { ...w.overview, ...w.owners[owner] } : w.overview)),
    markRead: vi.fn(async () => ({ ok: true as const, unread: 0, mentions: 0 })),
    addresses: vi.fn(async () => ({ ok: true as const, addresses: structuredClone(BOOK) })),
    channelMessages: vi.fn(async (channel: string) => {
      const c = w.channels[channel]!;
      return { ok: true as const, channel: channel as "general", messages: structuredClone(c.messages), older: c.older ?? null, total: c.messages.length, ...(w.reads?.[channel] ? { adminReads: structuredClone(w.reads[channel]) } : {}) };
    }),
    readingChannel: vi.fn(async (_channel: string, _owner: string) => ({ ok: true as const })),
    readingDm: vi.fn(async (_a: string, _b: string, _owner: string) => ({ ok: true as const })),
    channelThread: vi.fn(async (channel: string, id: string, o: { before?: string | null } = {}) => ({ ...threadPage(id, o.before), channel, adminReads: structuredClone(w.reads?.[channel] ?? []) }) as unknown as ThreadPageRead<ChannelMessage> & { channel: string }),
    dmThread: vi.fn(async (_a: string, _b: string, id: string, o: { before?: string | null } = {}) => ({ ...threadPage(id, o.before), thread: "dm:x" }) as unknown as ThreadPageRead<DirectMessage> & { thread: string }),
    conversationThread: vi.fn(async (id: string, messageId: string, o: { before?: string | null } = {}) => ({ ...threadPage(messageId, o.before), conversation: (w.overview.conversations ?? []).find((c) => c.id === id)!, adminReads: [] }) as unknown as ThreadPageRead<ConversationMessage> & { conversation: ConversationInfo }),
    groupChannelThread: vi.fn(async (groupId: number, id: string, o: { before?: string | null } = {}) => ({ ...threadPage(id, o.before), channel: `gch:${groupId}` }) as unknown as ThreadPageRead<ChannelMessage> & { channel: string }),
    readGroupChannelThread: vi.fn(async (groupId: number, id: string, o: { before?: string | null } = {}) => ({ ...threadPage(id, o.before), channel: `gch:${groupId}`, adminReads: structuredClone(w.gcReads ?? []), read: w.gcNote ?? null }) as unknown as ThreadPageRead<ChannelMessage> & { channel: string }),
    post: vi.fn(async (channel: string, text: string, threadOf?: string | null) => {
      if (w.postError) throw w.postError;
      if (threadOf) return { ok: true as const, message: reply(threadOf, cmsg(`reply-${text}`, text, { threadOf })) as ChannelMessage, warnings: [] as string[] };
      const m = cmsg(`new-${w.channels[channel]!.messages.length}`, text);
      w.channels[channel]!.messages.push(m);
      return { ok: true as const, message: m, warnings: [] as string[] };
    }),
    pause: vi.fn(async (channel: string, paused: boolean, everyone = false, _owner?: string | null) => {
      w.overview.channels = w.overview.channels.map((c) => (c.id === channel ? { ...c, paused, pausedForEveryone: everyone && paused } : c));
      return { ok: true as const };
    }),
    disconnect: vi.fn(async (channel: string, disconnected: boolean, _owner?: string | null) => {
      w.overview.channels = w.overview.channels.map((c) => (c.id === channel ? { ...c, disconnected } : c));
      return { ok: true as const };
    }),
    clear: vi.fn(async (channel: string, _owner?: string | null) => {
      w.channels[channel]!.messages = [];
      w.overview.channels = w.overview.channels.map((c) => (c.id === channel ? { ...c, messages: 0 } : c));
      return { ok: true as const };
    }),
    dmMessages: vi.fn(async (a: string, b: string, o: { before?: string | null } = {}) => {
      const key = [a === "me" ? "person:ed" : a, b].sort().join("|");
      const hit = Object.keys(w.dms).find((k) => k.split("|").sort().join("|") === key);
      const live = a === "me" ? w.overview.agents.find((x) => x.sessionId === b) : undefined;
      if (!hit && live) return { ok: true as const, thread: "dm:fresh", a: ME, b: agent(live.sessionId, live.name, live.machine), messages: [], older: null, total: 0, ended: [], owner: "Ed", paused: false, roundTrips: { used: 0, cap: 0 } };
      if (!hit) throw new RespondError(w.overview.me.person ? 404 : 403, { error: w.overview.me.person ? "There is no such conversation." : "Only its owner and an Admin can read a conversation." });
      return pageOf(hit, o.before ?? null);
    }),
    sendDm: vi.fn(async (_a: string, b: string, text: string, threadOf?: string | null) => {
      if (threadOf) return { ok: true as const, message: reply(threadOf, dmsg(`reply-${text}`, ME, agent(b, "x"), text, { state: "queued", threadOf })) as DirectMessage, skipped: [] as { name: string; why: string }[], errors: [] as { name: string; error: string }[] };
      const m = dmsg(`sent-${text}`, ME, agent(b, "x"), text, { state: "queued" });
      return { ok: true as const, message: m, skipped: [] as { name: string; why: string }[], errors: [] as { name: string; error: string }[] };
    }),
    deleteDm: vi.fn(async (a: string, b: string) => {
      w.overview.directs = w.overview.directs.filter((d) => !(d.a.sessionId === a && d.b.sessionId === b));
      return { ok: true as const, removed: 1 };
    }),
    pauseLink: vi.fn(async (a: string, b: string, paused: boolean) => {
      w.overview.directs = w.overview.directs.map((d) => (d.a.reporterKey === a && d.b.reporterKey === b ? { ...d, paused, state: paused ? ("paused" as const) : ("active" as const) } : d));
      return { ok: true as const };
    }),
    link: vi.fn(async (a: string, b: string, op: "pause" | "resume" | "remove" | "allow") => {
      const link = ({ pause: "paused", resume: "open", remove: "removed", allow: "open" } as const)[op];
      w.overview.directs = w.overview.directs.map((d) => (d.a.sessionId === a && d.b.sessionId === b && d.cross ? { ...d, cross: { ...d.cross, link } } : d));
      return { ok: true as const, link };
    }),
    createChannel: vi.fn(async (name: string, description: string, link: ChannelLink | null) => {
      const c = channelOf(name, { description, link, openedBy: "Ed", messages: 0, can: { pause: true, pauseEveryone: false, disconnect: true, removeAll: false, editDescription: true, removeChannel: false } });
      w.overview.channels.splice(w.overview.channels.length - 1, 0, c);
      w.channels[name] = { messages: [] };
      return { ok: true as const, channel: c };
    }),
    describeChannel: vi.fn(async (channel: string, description: string) => {
      w.overview.channels = w.overview.channels.map((c) => (c.id === channel ? { ...c, description } : c));
      return { ok: true as const, channel: w.overview.channels.find((c) => c.id === channel)! };
    }),
    removeChannel: vi.fn(async (channel: string) => {
      w.overview.channels = w.overview.channels.filter((c) => c.id !== channel);
      return { ok: true as const, removed: 0 };
    }),
    directTargets: vi.fn(async (q = "") => ({ ok: true as const, targets: structuredClone(w.targets ?? []).filter((t) => `${t.name} ${t.owner}`.toLowerCase().includes(q.toLowerCase())) })),
    removeLink: vi.fn(async (a: string, b: string) => {
      w.overview.directs = w.overview.directs.map((d) => (d.a.reporterKey === a && d.b.reporterKey === b ? { ...d, canSend: { aToB: false, bToA: false } } : d));
      return { ok: true as const };
    }),
    // Editing and deleting a person's own message (#1269) is tested in chatEditDelete.test.tsx.
    editChannelMessage: vi.fn(async (_channel: string, id: string, text: string) => ({ ok: true as const, message: cmsg(id, text) })),
    deleteChannelMessage: vi.fn(async (_channel: string, id: string) => ({ ok: true as const, message: cmsg(id, "", { deletedAt: T0 }) })),
    editDmMessage: vi.fn(async (_a: string, _b: string, id: string, text: string) => ({ ok: true as const, message: dmsg(id, ME, TESTER, text) })),
    deleteDmMessage: vi.fn(async (_a: string, _b: string, id: string) => ({ ok: true as const, message: dmsg(id, ME, TESTER, "", { deletedAt: T0 }) })),
    // Conversations of people and agents (#1278) are tested in chatConversations.test.tsx.
    chatPeople: vi.fn(async (q = "") => ({ ok: true as const, people: w.overview.people.filter((x) => !x.you && x.name.toLowerCase().includes(q.toLowerCase())).map((x) => ({ name: x.name, conversation: null as string | null })) })),
    openConversation: vi.fn(async (members: ConversationMemberInput[], text?: string) => {
      const info: ConversationInfo = {
        id: `cnv_${(w.overview.conversations ?? []).length + 1}`,
        thread: "",
        members: [{ kind: "person", name: "Ed", you: true, addedBy: null, address: "Ed@console", sessionId: null }, ...members.map((m) => ({ kind: m.kind, name: m.kind === "person" ? m.name : m.sessionId, you: false, addedBy: "Ed", address: m.kind === "person" ? `${m.name}@console` : `${m.sessionId}@ed-mbp`, sessionId: m.kind === "agent" ? m.sessionId : null }))],
        hasAgent: members.some((m) => m.kind === "agent"),
        unread: 0,
        mentions: 0,
        messages: text ? 1 : 0,
        lastAt: T0,
        adminReading: [],
      };
      info.thread = `convo:${info.id}`;
      w.overview.conversations = [info, ...(w.overview.conversations ?? [])];
      w.convoMessages[info.id] = text ? [{ id: "k1", author: { kind: "person", name: "Ed", you: true }, text, createdAt: T0, editedAt: null, deletedAt: null, replyTo: null, canChange: true, changeWhy: null, deliveries: [] }] : [];
      return { ok: true as const, created: true, conversation: info, skipped: [] as string[] };
    }),
    conversationMessages: vi.fn(async (id: string) => ({ ok: true as const, conversation: (w.overview.conversations ?? []).find((c) => c.id === id)!, messages: structuredClone(w.convoMessages[id] ?? []), older: null, total: (w.convoMessages[id] ?? []).length, adminReads: [] })),
    sendConversation: vi.fn(async (id: string, text: string, threadOf?: string | null) => {
      if (threadOf) return { ok: true as const, message: reply(threadOf, { id: `reply-${text}`, author: { kind: "person", name: "Ed", you: true }, text, createdAt: T0, editedAt: null, deletedAt: null, replyTo: null, canChange: true, changeWhy: null, deliveries: [], threadOf }) as ConversationMessage, skipped: [] as string[] };
      const m: ConversationMessage = { id: `k${(w.convoMessages[id] ?? []).length + 1}`, author: { kind: "person", name: "Ed", you: true }, text, createdAt: T0, editedAt: null, deletedAt: null, replyTo: null, canChange: true, changeWhy: null, deliveries: [] };
      w.convoMessages[id] = [...(w.convoMessages[id] ?? []), m];
      return { ok: true as const, message: m, skipped: [] as string[] };
    }),
    // Refused until a test says otherwise.
    editConversationMessage: vi.fn(async (_id: string, _messageId: string, _text: string): Promise<{ ok: true; message: ConversationMessage }> => {
      throw new Error("not used by this suite");
    }),
    deleteConversationMessage: vi.fn(async (_id: string, _messageId: string): Promise<{ ok: true; message: ConversationMessage }> => {
      throw new Error("not used by this suite");
    }),
    addConversationMembers: vi.fn(async (id: string, members: ConversationMemberInput[]) => {
      const c = (w.overview.conversations ?? []).find((x) => x.id === id)!;
      c.members = [...c.members, ...members.map((m) => ({ kind: m.kind, name: m.kind === "person" ? m.name : (w.targets ?? []).find((t) => t.sessionId === m.sessionId)?.name ?? m.sessionId, you: false, addedBy: "Ed", address: m.kind === "person" ? `${m.name}@console` : null, sessionId: m.kind === "agent" ? m.sessionId : null }))];
      c.hasAgent = c.members.some((m) => m.kind === "agent");
      return { ok: true as const, conversation: c };
    }),
    leaveConversation: vi.fn(async () => ({ ok: true as const, deleted: false })),
    readingConversation: vi.fn(async () => ({ ok: true as const })),
    // Group channels (#1492) are tested at the end of this file.
    groupChannels: vi.fn(async () => ({ ok: true as const, channels: structuredClone(w.groupChannels), others: structuredClone(w.gcOthers ?? []) })),
    readGroupChannel: vi.fn(async (groupId: number) => ({ ok: true as const, channel: `gch:${groupId}`, items: structuredClone(w.gcItems[groupId] ?? []), older: null as string | null, adminReads: structuredClone(w.gcReads ?? []), read: w.gcNote ?? null })),
    readingGroupChannel: vi.fn(async () => ({ ok: true as const })),
    groupChannelReads: vi.fn(async () => ({ ok: true as const, adminReads: structuredClone(w.gcReads ?? []) })),
    groupChannelMessages: vi.fn(async (groupId: number) => {
      const items = w.gcItems[groupId];
      if (!items || !w.groupChannels.some((c) => c.groupId === groupId)) throw new RespondError(404, { ok: false, error: "There is no such conversation." });
      return { ok: true as const, channel: `gch:${groupId}`, items: structuredClone(items), older: null as string | null, ...(w.gcReads ? { adminReads: structuredClone(w.gcReads) } : {}) };
    }),
    sendGroupChannel: vi.fn(async (groupId: number, text: string, threadOf?: string | null) => {
      if (threadOf) return { ok: true as const, message: reply(threadOf, cmsg(`reply-${text}`, text, { threadOf })) as ChannelMessage, warnings: [] as string[] };
      const m = cmsg(`gm-${(w.gcItems[groupId] ?? []).length}`, text);
      w.gcItems[groupId] = [...(w.gcItems[groupId] ?? []), { kind: "message" as const, message: m }];
      return { ok: true as const, message: m, warnings: [] as string[] };
    }),
    editGroupChannelMessage: vi.fn(async (_groupId: number, id: string, text: string) => ({ ok: true as const, message: cmsg(id, text, { editedAt: T0, canChange: true }) })),
    deleteGroupChannelMessage: vi.fn(async (_groupId: number, id: string) => ({ ok: true as const, message: cmsg(id, "", { deletedAt: T0 }) })),
    addGroupChannelAgent: vi.fn(async (groupId: number, sessionId: string) => {
      const a = w.overview.agents.find((x) => x.sessionId === sessionId)!;
      w.groupChannels = w.groupChannels.map((c) => (c.groupId === groupId ? { ...c, agents: [...c.agents, { sessionId, name: a.name, owner: "Ed", mine: true, active: true, live: true }] } : c));
      return { ok: true as const };
    }),
    removeGroupChannelAgent: vi.fn(async (groupId: number, sessionId: string) => {
      w.groupChannels = w.groupChannels.map((c) => (c.groupId === groupId ? { ...c, agents: c.agents.filter((x) => x.sessionId !== sessionId) } : c));
      return { ok: true as const };
    }),
    pauseGroupChannel: vi.fn(async (groupId: number, paused: boolean) => {
      w.groupChannels = w.groupChannels.map((c) => (c.groupId === groupId ? { ...c, paused } : c));
      return { ok: true as const };
    }),
    disconnectGroupChannel: vi.fn(async (groupId: number, disconnected: boolean) => {
      w.groupChannels = w.groupChannels.map((c) => (c.groupId === groupId ? { ...c, disconnected } : c));
      return { ok: true as const };
    }),
    // Pins (#1036): kept by the conversation's path, and marked on the message so the next read shows it.
    pin: vi.fn(async (place: string, id: string, _owner?: string | null) => {
      if (w.pinError) throw w.pinError;
      const list = (w.pins ??= {})[place] ?? [];
      if (list.some((p) => p.messageId === id)) return { ok: true as const, pinned: false };
      const at = T0 + list.length + 1;
      w.pins[place] = [...list, { messageId: id, byId: 1, byName: "Ed", at }];
      const m = messagesAt(w, place).find((x) => x.id === id);
      if (m) m.pinned = { byId: 1, byName: "Ed", at };
      return { ok: true as const, pinned: true };
    }),
    unpin: vi.fn(async (place: string, id: string, _owner?: string | null) => {
      if (w.pinError) throw w.pinError;
      w.pins = { ...w.pins, [place]: (w.pins?.[place] ?? []).filter((p) => p.messageId !== id) };
      const m = messagesAt(w, place).find((x) => x.id === id);
      if (m) m.pinned = null;
      return { ok: true as const, notice: null, told: 0 };
    }),
    // What a pin holds (#1515): a test sets `w.pinMemory`; without it the read is not found, as from a server older than #1515, and an unpin goes at once.
    pinMemory: vi.fn(async (_id: string) => {
      if (!w.pinMemory) throw new RespondError(404, { ok: false, error: "This message is not pinned here." });
      return structuredClone(w.pinMemory);
    }),
    departedPinners: vi.fn(async () => ({ ok: true as const, people: [] })),
    assignPins: vi.fn(async (_from: number, _to: number) => ({ ok: true as const, pins: 0, memories: 0 })),
    pinRecipientsPath: (from: number) => `/api/fleet/respond/chat/admin/pins/departed/${from}/recipients`,
    pins: vi.fn(async (place: string, page: number, size: number, _owner?: string | null) => {
      const all = pinItems(w, place);
      return { ok: true as const, items: all.slice((page - 1) * size, page * size), total: all.length, page, size };
    }),
    pinStrip: vi.fn(async (place: string, limit: number, _owner?: string | null) => {
      const all = pinItems(w, place);
      return { ok: true as const, items: all.slice(0, limit), total: all.length };
    }),
    pinNotices: vi.fn(async () => ({ ok: true as const, serverTime: T0, total: (w.pinNotices ?? []).length, notices: structuredClone(w.pinNotices ?? []) })),
    acknowledgePinNotice: vi.fn(async (id: number) => {
      w.pinNotices = (w.pinNotices ?? []).filter((n) => n.id !== id);
      return { ok: true as const };
    }),
    // Each route answers its own audience only, the words all in the text, narrowed to a conversation, pinned first and then the newest, as the server does.
    search: vi.fn(async (route: SearchRoute, body: SearchBody) => {
      const err = w.searchError?.[route];
      if (err) throw err;
      const words = body.query.toLowerCase().split(/\s+/).filter(Boolean);
      const all = (w.found?.[route] ?? []).filter((i) => (!body.conversation || i.thread === body.conversation) && words.every((x) => i.text.toLowerCase().includes(x)));
      all.sort((a, b) => (a.pinned === b.pinned ? b.at - a.at || (a.id < b.id ? -1 : 1) : a.pinned ? -1 : 1));
      return { ok: true as const, audience: all[0]?.audience ?? "public", items: structuredClone(all.slice(body.offset, body.offset + body.limit)), total: all.length, offset: body.offset, limit: body.limit };
    }),
    searchReading: vi.fn(async (picked: number[]) => ({ ok: true as const, channels: picked })),
  } satisfies ChatApi;
  return { api, w };
}

function respondApi(me: RespondMe): RespondApi {
  return { me: vi.fn(async () => me), signIn: vi.fn(), signOut: vi.fn(), ask: vi.fn(), answer: vi.fn(), message: vi.fn(), discard: vi.fn() } as unknown as RespondApi;
}
const peersApi = () => ({ read: vi.fn(async () => ({ enabled: true, owner: "Ed", requests: [], reporters: [], rights: [], serverTime: T0, serverStartedAt: 0, defaults: { trust: false, onRequest: "ask", newSend: "ask", limits: {} }, limits: { server: {}, effective: {} } })), setRight: vi.fn(), setDefaults: vi.fn(), answer: vi.fn() }) as unknown as PeersApi;

const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

/** A channel's pin asks which project first (#1515): the test picks Just me and pins. */
async function chooseJustMe() {
  await flush();
  const dialog = screen.getByRole("dialog", { name: "Pin this message as a memory" });
  fireEvent.change(within(dialog).getByTestId("chat-pin-project"), { target: { value: "me" } });
  fireEvent.click(within(dialog).getByTestId("chat-pin-send"));
  await flush();
}

function page(opts: { chat?: ReturnType<typeof fakeChat>; me?: RespondMe; peersFlag?: boolean; sessions?: ReturnType<typeof makeSession>[]; wall?: { notices: Record<string, boolean>; showBackgroundSessions: boolean; cardTitleMachine: boolean }; view?: "wall"; requestReads?: RequestReadRecord[] } = {}) {
  const chat = opts.chat ?? fakeChat();
  const sessions = [
    makeSession({ id: "s-dash", name: "claude-dashboard", status: "running", lastSeenAt: T0, owner: "Ed", ownerId: 1, machine: { name: "ed-mbp", id: "m1", os: "macOS 26.1" } }),
    makeSession({ id: "s-tester", name: "Tester", status: "waiting", waitReason: "input", lastSeenAt: T0, owner: "Ed", ownerId: 1, machine: { name: "ci-runner-01", id: "m2", os: "Ubuntu 24.04" } }),
    ...(opts.sessions ?? []),
  ];
  const state = stateFrom({ sessions, features: { "activity-feed": true, "peer-messaging": opts.peersFlag ?? true }, ...(opts.wall ? { wall: opts.wall } : {}) });
  const requestReadsSeen = vi.fn(async (_ids: string[]) => ({ ok: true as const, seen: 1 }));
  const respond = { ...respondApi(opts.me ?? ED), requestReads: vi.fn(async () => ({ ok: true as const, serverTime: T0, records: opts.requestReads ?? [] })), requestReadsSeen };
  const props = { chat: opts.view !== "wall", respondApi: respond, peersApi: peersApi(), chatApi: chat.api };
  const view = render(<FleetView {...props} state={state} />);
  // Each signal moves the state on from the last one, so a second signal in a test is a new signal and not the same one again.
  let current = state;
  const signal = () => {
    current = fleetReducer(current, { type: "chat" });
    view.rerender(<FleetView {...props} state={current} />);
  };
  return { chat, state, signal, requestReadsSeen, peers: props.peersApi, ...view };
}

const row = (key: string) => screen.getByTestId(`chat-row-${key}`);
const thread = () => screen.getByTestId("chat-thread");
const box = () => screen.getByTestId("chat-box") as HTMLTextAreaElement;
const options = () => within(screen.getByTestId("chat-listbox")).queryAllByRole("option");
const rowBtn = (key: string) => row(key).querySelector(".ch-row") as HTMLElement;
const open = async (key: string) => {
  fireEvent.click(rowBtn(key));
  await flush();
};

beforeEach(() => {
  localStorage.clear();
  window.location.hash = "#/chat";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ entries: [], since: T0, live: true, enabled: true, serverTime: T0 }) })));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the page", () => {
  it("names itself in the top bar's pill and leaves its own link off", async () => {
    page();
    await flush();
    expect(screen.getByText("Chat", { selector: ".pill" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Chat" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Chat" })).toBeInTheDocument();
  });

  // #1099: the rules left the bottom of the page for a modal that the (i) beside the title opens.
  it("keeps the rules out of the page and opens them from the (i) beside the title", async () => {
    page();
    await flush();
    const info = screen.getByRole("button", { name: "Chat privacy and controls" });
    expect(info).toHaveAttribute("aria-expanded", "false");
    // The (i) sits in the banner, beside the description, and the page body has no title or description of its own (#1209).
    expect(info.closest(".banner")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Chat" })).toHaveClass("vh");
    expect(document.querySelector(".apage .page-h")).toBeNull();
    expect(screen.queryByText(/A conversation with another person's agent is read by that person/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(info);
    const dialog = screen.getByRole("dialog", { name: "About Chat" });
    expect(info).toHaveAttribute("aria-expanded", "true");
    expect(within(dialog).getByText(PAGE_INFO.chat.description)).toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { level: 3, name: "Chat privacy and controls" })).toBeInTheDocument();
    for (const group of ["Who reads what", "How agents act", "Stopping a session", "Admins"]) expect(within(dialog).getByRole("heading", { level: 3, name: group })).toBeInTheDocument();
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(8);
    expect(within(dialog).getByText(/A conversation with another person's agent is read by that person, the agent's owner and an Admin/)).toBeInTheDocument();
    expect(within(dialog).getByText(/While an Admin reads, the person sees a red notice at the top of the thread/)).toBeInTheDocument();
  });

  it("closes the rules with the X, Esc or the dimmed area, and gives focus back to the (i)", async () => {
    page();
    await flush();
    const info = screen.getByRole("button", { name: "Chat privacy and controls" });
    fireEvent.click(info);
    fireEvent.click(screen.getByRole("button", { name: "Close (Esc)" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(info).toHaveFocus();
    expect(info).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(info);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(info).toHaveFocus();
    fireEvent.click(info);
    const scrim = document.querySelector(".scrim") as HTMLElement;
    fireEvent.mouseDown(scrim);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(info).toHaveFocus();
  });

  it("has no (i) while messaging is off or nobody is signed in", async () => {
    page({ peersFlag: false });
    await flush();
    expect(screen.queryByRole("button", { name: "Chat privacy and controls" })).toBeNull();
    cleanup();
    page({ me: OUT });
    await flush();
    expect(screen.queryByRole("button", { name: "Chat privacy and controls" })).toBeNull();
  });

  it("says messaging is off, and asks a signed-out browser to sign in without reading anything", async () => {
    const off = page({ peersFlag: false });
    await flush();
    expect(screen.getByText("Orchestrator messaging is off")).toBeInTheDocument();
    expect(off.chat.api.overview).not.toHaveBeenCalled();
    cleanup();
    const out = page({ me: OUT });
    await flush();
    expect(screen.getByText("Sign in to use Chat")).toBeInTheDocument();
    expect(out.chat.api.overview).not.toHaveBeenCalled();
  });

  it("says why when it cannot read, and tries again on a button", async () => {
    const chat = fakeChat();
    chat.api.overview.mockRejectedValueOnce(new RespondError(500, { error: "the store is busy" }));
    page({ chat });
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load Chat: the store is busy.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(screen.getByRole("navigation", { name: "Chat" })).toBeInTheDocument();
  });
});

describe("the panes, as the Board has them", () => {
  const left = () => screen.getByRole("button", { name: /(Collapse|Expand) the left pane/ });
  const right = () => screen.getByRole("button", { name: /(Collapse|Expand) the right pane/ });

  it("keeps the orchestrator list and the Activity panel, collapsed at first, with their edge tabs beside the page", async () => {
    const { container } = page();
    await flush();
    const cols = container.querySelector<HTMLElement>(".cols")!;
    expect(cols).toContainElement(screen.getByTestId("chat-split"));
    expect(container.querySelector(".rail")).not.toBeNull();
    expect(container.querySelector(".side")).not.toBeNull();
    expect(left()).toHaveClass("edge-tab", "edge-tab-shut");
    expect(right()).toHaveClass("edge-tab", "edge-tab-shut");
    expect(cols.style.getPropertyValue("--rail-w")).toBe("24px");
    expect(cols.style.getPropertyValue("--side-w")).toBe("24px");
    // Chat has no legend and no wall mode of its own.
    expect(container.querySelector(".legend")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enter wall mode" })).toBeNull();
  });

  it("remembers a pane the person opens for Chat only, and leaves the console's flags alone", async () => {
    page();
    await flush();
    fireEvent.click(left());
    expect(left()).not.toHaveClass("edge-tab-shut");
    expect(JSON.parse(localStorage.getItem("podium.collapsed.chat")!)).toEqual({ left: false, right: true, top: false });
    expect(localStorage.getItem("podium.collapsed")).toBeNull();
    expect(localStorage.getItem("podium.collapsed.board")).toBeNull();
    expect(localStorage.getItem("podium.collapsed.reporters")).toBeNull();
  });

  it("opens the list with [ and the Activity panel with ], and w does nothing", async () => {
    localStorage.setItem("podium.shortcuts", "true");
    page();
    await flush();
    fireEvent.keyDown(document, { key: "[" });
    expect(left()).not.toHaveClass("edge-tab-shut");
    fireEvent.keyDown(document, { key: "]" });
    expect(right()).not.toHaveClass("edge-tab-shut");
    fireEvent.keyDown(document, { key: "w" });
    expect(document.querySelector(".podium")).not.toHaveClass("wall-on");
  });
});

/** The words of each section title in the sidebar (a title is a fold button holding the words and a count, and may be followed by a "+"). */
const titles = (nav: { getAllByRole: (role: string) => HTMLElement[] }) => nav.getAllByRole("heading").map((h) => h.querySelector(".ch-fold > span")?.textContent ?? h.textContent);

describe("the sidebar", () => {
  it("shows how long Chat keeps messages, from the overview, and says more to an Admin (#1495)", async () => {
    const w = world();
    w.overview.settings.retainDays = 90;
    page({ chat: fakeChat(w) });
    await flush();
    const keep = document.getElementById("keep")!;
    expect(keep).toHaveTextContent("Chat keeps messages for 90 days.");
    expect(keep).toHaveTextContent("A group channel's membership lines are never removed.");
    expect(keep).not.toHaveTextContent("Admin > Settings");
    cleanup();
    const a = world();
    a.overview.settings.retainDays = 1;
    a.overview.me = { name: "Root", admin: true, person: false };
    page({ chat: fakeChat(a), me: ROOT });
    await flush();
    expect(document.getElementById("keep")).toHaveTextContent("Chat keeps messages for 1 day.");
    expect(document.getElementById("keep")).toHaveTextContent("An Admin sets it in Admin > Settings. A group channel's membership lines are never removed, and retention never removes an archived channel.");
  });

  it("lists Channels, Direct Messages with their tags and unread counts, and People and agents with state and role", async () => {
    page();
    await flush();
    const nav = within(screen.getByRole("navigation", { name: "Chat" }));
    expect(titles(nav)).toEqual(["Channels", "Direct Messages", "People and agents"]);
    expect(row("c:general")).toHaveTextContent("General");
    expect(row("c:group")).toHaveTextContent("My group");
    expect(within(row("c:group")).getByLabelText("1 mention of you")).toHaveTextContent("@ 1");
    expect(row("d:dm:s-dash|s-tester")).toHaveTextContent("claude-dashboard, Tester");
    expect(row("d:dm:s-dash|s-tester")).toHaveTextContent("Two agents, and you");
    expect(within(row("d:dm:s-dash|s-tester")).getByLabelText("2 new")).toBeInTheDocument();
    expect(row("d:dm:person:ed|s-notes")).toHaveTextContent("You and one agent");
    expect(row("d:dm:s-dash|s-notes")).toHaveTextContent("Paused");
    expect(row("a:s-tester")).toHaveTextContent("Orchestrator on ci-runner-01, waiting for you");
  });

  it("takes the state's color on hover and focus in People and agents, as the icon does", async () => {
    page();
    await flush();
    expect(row("a:s-dash")).toHaveClass("hl-running");
    expect(row("a:s-tester")).toHaveClass("hl-waiting");
    expect(row("a:s-dash").querySelector("svg.si-running")).not.toBeNull();
    expect(row("a:s-tester").querySelector("svg.si-waiting")).not.toBeNull();
  });

  it("opens an agent's conversation, or starts one when there is none", async () => {
    page();
    await flush();
    fireEvent.click(rowBtn("a:s-notes"));
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("infra-notes");
    expect(within(thread()).getByText("Add the install steps.")).toBeInTheDocument();
  });

  it("starts a new conversation with an agent that has none, and sends to it through 'me'", async () => {
    const w = world();
    w.overview.directs = [];
    w.dms = {};
    w.dms["person:ed|s-dash"] = { messages: [] };
    w.overview.directs = [direct(ME, DASH, { messages: 0, thread: "dm:x" })];
    const chat = fakeChat(w);
    // Hide it from the list so the agent row starts a fresh one.
    chat.api.overview.mockImplementation(async () => ({ ...structuredClone(w.overview), directs: [] }));
    chat.api.dmMessages.mockImplementation(async () => ({ ok: true, thread: "dm:x", a: ME, b: DASH, messages: [], older: null, total: 0, ended: [], owner: "Ed", paused: false, roundTrips: { used: 0, cap: 0 } }));
    page({ chat });
    await flush();
    fireEvent.click(rowBtn("a:s-dash"));
    await flush();
    expect(chat.api.dmMessages).toHaveBeenCalledWith("me", "s-dash", expect.anything());
    expect(screen.getByText("Message claude-dashboard")).toBeInTheDocument();
    fireEvent.change(box(), { target: { value: "hello" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(chat.api.sendDm).toHaveBeenCalledWith("me", "s-dash", "hello");
  });

  it("shows nothing for a person's own things to someone without a person, and says why", async () => {
    const w = world();
    w.overview.me = { name: "Root", admin: true, person: false };
    w.overview.channels = [channelOf("general", { can: { pause: false, pauseEveryone: true, disconnect: false, removeAll: true, editDescription: false, removeChannel: false } })];
    w.overview.directs = [];
    w.overview.agents = [];
    page({ chat: fakeChat(w), me: ROOT });
    await flush();
    const nav = within(screen.getByRole("navigation", { name: "Chat" }));
    expect(titles(nav)).toEqual(["Read as an Admin", "Channels"]);
    expect(nav.getByText(/belong to a person/)).toBeInTheDocument();
  });
});

describe("an agent that leaves People and agents (#1110)", () => {
  it("fades out with the wall's leave class for the wall's leave time, then goes, and does not offer its row while it does", async () => {
    const jest = vi.useFakeTimers({ toFake: ["Date", "setInterval", "setTimeout"] });
    jest.setSystemTime(T0);
    const p = page();
    await flush();
    expect(row("a:s-notes")).not.toHaveClass("leave");
    p.chat.w.overview.agents = p.chat.w.overview.agents.filter((a) => a.sessionId !== "s-notes");
    p.signal();
    await flush();
    expect(row("a:s-notes")).toHaveClass("leave");
    expect(row("a:s-dash")).not.toHaveClass("leave");
    expect(within(row("a:s-notes")).getAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(within(row("a:s-dash")).getAllByRole("button").some((b) => (b as HTMLButtonElement).disabled)).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(LEAVE_MS + 1);
    });
    expect(screen.queryByTestId("chat-row-a:s-notes")).toBeNull();
    expect(row("a:s-dash")).toBeInTheDocument();
  });

  it("keeps a row that came back before its animation ended", async () => {
    const jest = vi.useFakeTimers({ toFake: ["Date", "setInterval", "setTimeout"] });
    jest.setSystemTime(T0);
    const p = page();
    await flush();
    const notes = p.chat.w.overview.agents.find((a) => a.sessionId === "s-notes")!;
    p.chat.w.overview.agents = p.chat.w.overview.agents.filter((a) => a !== notes);
    p.signal();
    await flush();
    expect(row("a:s-notes")).toHaveClass("leave");
    p.chat.w.overview.agents = [...p.chat.w.overview.agents, notes];
    p.signal();
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(LEAVE_MS + 1);
    });
    expect(row("a:s-notes")).not.toHaveClass("leave");
  });
});

describe("a person who is not Ed", () => {
  it("sees General and nothing of Ed's, and a conversation they cannot read says who can", async () => {
    const w = world();
    w.overview.me = { name: "Maya", admin: false, person: true };
    w.overview.channels = [channelOf("general")];
    w.overview.directs = [];
    w.overview.agents = [];
    const chat = fakeChat(w);
    page({ chat, me: { ...ED, name: "Maya" } });
    await flush();
    const nav = within(screen.getByRole("navigation", { name: "Chat" }));
    expect(nav.queryByText("My group")).toBeNull();
    expect(nav.queryByText("claude-dashboard, Tester")).toBeNull();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("General");
  });

  it("explains an unreadable conversation: only its owner and an Admin can read it", async () => {
    const w = world();
    const chat = fakeChat(w);
    chat.api.dmMessages.mockRejectedValue(new RespondError(403, { error: "Only its owner and an Admin can read a conversation." }));
    page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    expect(screen.getByTestId("chat-unreadable")).toHaveTextContent("Only the person who owns this conversation and an Admin can read it.");
  });
});

describe("the thread", () => {
  it("opens General first, with the audience line and the newest message last", async () => {
    page();
    await flush();
    const t = thread();
    expect(within(t).getByRole("heading", { level: 2 })).toHaveTextContent("General");
    expect(t).toHaveTextContent("Everyone signed in to this server can read and post here.");
    const items = within(t).getAllByTestId("chat-message");
    expect(items.map((li) => li.querySelector(".who")!.textContent)).toEqual(["Maya", "You"]);
    expect(within(items[1]!).getByText("Posted")).toBeInTheDocument();
    expect(within(items[1]!).queryByText(/No agent was addressed/)).toBeNull();
    expect(within(items[0]!).getByText("Posted")).toBeInTheDocument();
  });

  it("shows a Direct Message with its people, delivery lines, a redaction marker, and text as text", async () => {
    page();
    await flush();
    await open("d:dm:s-dash|s-tester");
    const t = thread();
    expect(t).toHaveTextContent("Only you and an Admin can read this.");
    expect(t).toHaveTextContent("Agents addressing each other: 3 of 10 round trips.");
    // The two parties are named by avatars before the title, and a Direct Message has the same panel as every conversation, whose Members tab lists the two of them (#1608).
    expect(within(t).getByRole("button", { name: /^Members, 2\./ })).toBeInTheDocument();
    expect(t.querySelector(".ch-head h2 .ch-av-pair")).not.toBeNull();
    const msgs = within(t).getAllByTestId("chat-message");
    expect(within(msgs[0]!).getByText(/Delivered at \d\d:\d\d\./)).toBeInTheDocument();
    expect(within(msgs[1]!).getByText("[redacted]")).toHaveClass("rd");
    // The markup in a message is text: no element was made from it.
    expect(t.querySelector("img")).toBeNull();
    expect(msgs[1]!).toHaveTextContent('<img src=x onerror="alert(1)">');
    expect(within(msgs[2]!).getByText("Waiting: Tester is working. It gets this when its turn ends.")).toBeInTheDocument();
    expect(msgs[2]!).toHaveClass("mine");
  });

  it("shows a reply, each mention's state, and the server's reason for a held one, generically", async () => {
    page();
    await flush();
    await open("c:group");
    const msgs = within(thread()).getAllByTestId("chat-message");
    expect(msgs[1]!.querySelector(".who")).toHaveTextContent("Tester orchestrator on ci-runner-01 replying to you");
    expect(msgs[1]!).toHaveClass("reply");
    expect(within(msgs[0]!).getByText("Tester@ci-runner-01 waiting")).toBeInTheDocument();
    expect(within(msgs[0]!).getByText("Waiting: Tester gets this when its current turn ends.")).toBeInTheDocument();
    // The chip carries the state word; the reason is on the delivery line, once.
    expect(within(msgs[2]!).getByText("claude-dashboard@ed-mbp held")).toBeInTheDocument();
    expect(within(msgs[2]!).getByText("Held: My group is paused. It goes when the channel resumes.")).toBeInTheDocument();
    expect(msgs[2]!.textContent!.match(/My group is paused/g)).toHaveLength(1);
    expect(msgs[0]!.querySelector(".ch-mention")).toHaveTextContent("@Tester@ci-runner-01");
  });

  it("says Showing N of M and pages back with Earlier messages, in order, without moving the newest", async () => {
    const chat = fakeChat();
    page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    expect(within(thread()).getAllByRole("status")[0]!).toHaveTextContent("Showing 3 of 6");
    fireEvent.click(within(thread()).getByRole("button", { name: "Earlier messages" }));
    await flush();
    expect(chat.api.dmMessages).toHaveBeenLastCalledWith("s-dash", "s-tester", { before: "cur-1", limit: 50 });
    expect(within(thread()).getAllByRole("status")[0]!).toHaveTextContent("Showing 4 of 6");
    expect(within(thread()).getAllByTestId("chat-message")[0]).toHaveTextContent("An older message.");
    expect(within(thread()).queryByRole("button", { name: "Earlier messages" })).toBeNull();
  });

  it("goes to the newest message on opening and after a send, and keeps its place otherwise", async () => {
    page();
    await flush();
    const body = () => thread().querySelector(".ch-body") as HTMLElement;
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 900 });
    try {
      await open("c:group");
      expect(body().scrollTop).toBe(900);
      body().scrollTop = 120;
      fireEvent.scroll(body());
      // Opening a menu or reading again does not move it.
      fireEvent.click(within(row("c:group")).getByRole("button", { name: "Actions for My group" }));
      expect(body().scrollTop).toBe(120);
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      fireEvent.change(box(), { target: { value: "another" } });
      fireEvent.keyDown(box(), { key: "Enter" });
      await flush();
      expect(body().scrollTop).toBe(900);
    } finally {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
    }
  });

  it("moves the focus to the thread's heading when one is opened", async () => {
    page();
    await flush();
    await open("c:group");
    expect(document.activeElement).toBe(document.getElementById("th-h"));
  });

  it("marks the thread read up to its newest message when something was new", async () => {
    const chat = fakeChat();
    page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    expect(chat.api.markRead).toHaveBeenCalledWith("dm:s-dash|s-tester", "m3");
  });
});

describe("two screens at 400 px", () => {
  it("opens the thread on a choice and goes back to the list", async () => {
    page();
    await flush();
    const split = screen.getByTestId("chat-split");
    expect(split).toHaveAttribute("data-pane", "side");
    await open("c:group");
    expect(split).toHaveAttribute("data-pane", "thread");
    fireEvent.click(screen.getByRole("button", { name: "Back to the list" }));
    expect(split).toHaveAttribute("data-pane", "side");
  });
});

describe("live", () => {
  it("reads the overview and the open thread again on the chat signal, once, and never on a timer", async () => {
    const jest = vi.useFakeTimers({ toFake: ["Date", "setInterval", "setTimeout"] });
    jest.setSystemTime(T0);
    const p = page();
    await flush();
    expect(p.chat.api.overview).toHaveBeenCalledTimes(1);
    expect(p.chat.api.channelMessages).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(120_000);
    });
    await flush();
    expect(p.chat.api.overview).toHaveBeenCalledTimes(1);
    p.chat.w.channels.general!.messages.push(cmsg("g3", "A new one from Maya.", { mine: false, authorName: "Maya", authorRef: "Maya" }));
    p.signal();
    await flush();
    expect(p.chat.api.overview).toHaveBeenCalledTimes(2);
    expect(p.chat.api.channelMessages).toHaveBeenCalledTimes(2);
    expect(within(thread()).getByText("A new one from Maya.")).toBeInTheDocument();
  });
});

describe("the box", () => {
  it("sends on Enter, adds a line on Shift+Enter, and leaves a key that is choosing an IME character alone", async () => {
    const p = page();
    await flush();
    fireEvent.change(box(), { target: { value: "line one" } });
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(p.chat.api.post).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(p.chat.api.post).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(p.chat.api.post).toHaveBeenCalledWith("general", "line one");
    expect(box().value).toBe("");
    expect(within(thread()).getAllByTestId("chat-message")).toHaveLength(3);
  });

  it("sends nothing for an empty box", async () => {
    const p = page();
    await flush();
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.click(screen.getByTestId("chat-send"));
    expect(p.chat.api.post).not.toHaveBeenCalled();
  });

  it("keeps what was typed across a render and in each thread, and clears it only when sent", async () => {
    const p = page();
    await flush();
    fireEvent.change(box(), { target: { value: "half a thought" } });
    p.signal();
    await flush();
    expect(box().value).toBe("half a thought");
    await open("c:group");
    expect(box().value).toBe("");
    await open("c:general");
    expect(box().value).toBe("half a thought");
  });

  it("shows the server's own words for 429, 409 and 422, keeps the draft, and says what to try for anything else", async () => {
    const chat = fakeChat();
    page({ chat });
    await flush();
    fireEvent.change(box(), { target: { value: "x" } });
    for (const [status, error] of [
      [429, "You are sending too fast. Wait 12 seconds."],
      [409, "Tester has ended, so Podium did not queue the message."],
      [422, "@group and @everyone are off, so nothing was sent."],
    ] as const) {
      chat.w.postError = new RespondError(status, { error });
      fireEvent.keyDown(box(), { key: "Enter" });
      await flush();
      expect(screen.getByTestId("chat-send-error")).toHaveTextContent(new RegExp(`^${error.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
      expect(box().value).toBe("x");
    }
    chat.w.postError = new RespondError(500, { error: "the store is busy" });
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(screen.getByTestId("chat-send-error")).toHaveTextContent("Could not send: the store is busy. Nothing was sent. Try again.");
    chat.w.postError = new Error("network");
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(screen.getByTestId("chat-send-error")).toHaveTextContent("Could not send: the server did not answer. Nothing was sent. Try again.");
  });

  it("is off, with the reason, in a paused or disconnected channel and a paused or removed link", async () => {
    const w = world();
    w.overview.channels = [channelOf("general", { paused: true }), channelOf("group", { disconnected: true })];
    w.overview.directs = [direct(DASH, TESTER, { state: "paused", paused: true }), direct(DASH, NOTES, { canSend: { aToB: false, bToA: false } })];
    page({ chat: fakeChat(w) });
    await flush();
    expect(box()).toBeDisabled();
    expect(thread()).toHaveTextContent("Paused: messages are held. Resume from the menu to send.");
    expect(screen.getByTestId("chat-send")).toBeDisabled();
    await open("c:group");
    expect(box()).toBeDisabled();
    expect(thread()).toHaveTextContent("Your agents are disconnected from this channel. Reconnect them from its menu to send.");
    await open("d:dm:s-dash|s-tester");
    expect(box()).toBeDisabled();
    expect(thread()).toHaveTextContent("Paused: messages are held.");
    await open("d:dm:s-dash|s-notes");
    expect(box()).toBeDisabled();
    expect(thread()).toHaveTextContent("This link was removed, so nothing can be sent. Delete the conversation to clear it from the list.");
  });

  it("says why it is off in its placeholder and ties the reason to the box, and is not a combobox", async () => {
    const w = world();
    w.overview.channels = [channelOf("general", { paused: true }), channelOf("group")];
    page({ chat: fakeChat(w) });
    await flush();
    expect(box()).toBeDisabled();
    expect(box()).toHaveAttribute("placeholder", "Paused");
    const why = document.getElementById(box().getAttribute("aria-describedby")!.split(" ")[0]!)!;
    expect(why).toHaveTextContent("Paused: messages are held. Resume from the menu to send.");
    expect(box()).not.toHaveAttribute("role");
    await open("c:group");
    expect(box()).toHaveAttribute("placeholder", "Write a message. Type @ to address someone.");
    expect(box()).toHaveAttribute("aria-describedby");
  });

  it("is off when every agent of a conversation has ended, and says so", async () => {
    const w = world();
    w.overview.directs = [direct(DASH, TESTER, { ended: ["claude-dashboard", "Tester"] })];
    const chat = fakeChat(w);
    page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    expect(box()).toBeDisabled();
    expect(thread()).toHaveTextContent("claude-dashboard and Tester have ended");
  });
});

describe("the @ combobox", () => {
  const type = (value: string) => {
    box().focus();
    fireEvent.change(box(), { target: { value, selectionStart: value.length } });
    box().setSelectionRange(value.length, value.length);
    fireEvent.change(box(), { target: { value } });
  };

  it("opens a listbox on @, backed by the server's addresses, and narrows as you type", async () => {
    const p = page();
    await flush();
    await open("c:group");
    type("hi @");
    await flush();
    expect(p.chat.api.addresses).toHaveBeenCalledWith("group");
    const list = screen.getByRole("listbox", { name: "People and agents" });
    expect(within(list).getAllByRole("option").map((o) => o.querySelector(".h")!.textContent)).toEqual([
      "@claude-dashboard@ed-mbp",
      "@Tester@ci-runner-01",
      "@Tester@build-pi",
      "@My Agent@ed-mbp",
      "@Maya@console",
      "@group",
      "@everyone",
    ]);
    expect(box()).toHaveAttribute("role", "combobox");
    expect(box()).toHaveAttribute("aria-expanded", "true");
    expect(box()).toHaveAttribute("aria-controls", list.id);
    expect(box().getAttribute("aria-activedescendant")).toBe(options()[0]!.id);
    expect(screen.getByTestId("chat-matches")).toHaveTextContent("7 people and agents. Use the arrow keys.");
    expect(screen.getByTestId("chat-matches")).toHaveAttribute("role", "status");
    type("hi @tes");
    expect(screen.getByTestId("chat-matches")).toHaveTextContent("2 people and agents. Use the arrow keys.");
    expect(within(list).getAllByRole("option").map((o) => o.querySelector(".h")!.textContent)).toEqual(["@Tester@ci-runner-01", "@Tester@build-pi"]);
    type("hi @my a");
    expect(within(list).getAllByRole("option").map((o) => o.querySelector(".h")!.textContent)).toEqual(["@My Agent@ed-mbp"]);
  });

  it("moves with the arrow keys, picks with Enter or Tab, and closes with Escape", async () => {
    const p = page();
    await flush();
    await open("c:group");
    type("@te");
    await flush();
        expect(options()[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    expect(box().getAttribute("aria-activedescendant")).toBe(options()[1]!.id);
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value).toBe("@Tester@build-pi ");
    // Picking is not sending.
    expect(p.chat.api.post).not.toHaveBeenCalled();
    type("@te");
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box().value).toBe("@Tester@ci-runner-01 ");
    type("@te");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(options()).toHaveLength(0);
    expect(screen.getByTestId("chat-matches")).toBeEmptyDOMElement();
    expect(box()).not.toHaveAttribute("aria-activedescendant");
  });

  it("loads the addresses again for the first @ after a send, so a flag an Admin turned on in between shows", async () => {
    const p = page();
    await flush();
    await open("c:group");
    type("@everyone stand up");
    await flush();
    expect(p.chat.api.addresses).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(box().value).toBe("");
    p.chat.api.addresses.mockClear();
    type("@");
    await flush();
    expect(p.chat.api.addresses).toHaveBeenCalledTimes(1);
  });

  it("lists @group and @everyone as off with the server's reason, and picking one does nothing", async () => {
    page();
    await flush();
    await open("c:group");
    type("@gr");
    await flush();
    const opt = options()[0]!;
    expect(opt).toHaveAttribute("aria-disabled", "true");
    expect(opt).toHaveTextContent("Off. An Admin turns it on in Admin > Settings.");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value).toBe("@gr");
    fireEvent.mouseDown(opt);
    expect(box().value).toBe("@gr");
  });

  it("picks an agent whose name holds a space, and one of two agents with the same name at different places", async () => {
    page();
    await flush();
    await open("c:group");
    type("@my a");
    await flush();
    fireEvent.mouseDown(options()[0]!);
    expect(box().value).toBe("@My Agent@ed-mbp ");
    type("see @Tester@b");
    await flush();
    expect(options()).toHaveLength(1);
    fireEvent.mouseDown(options()[0]!);
    expect(box().value).toBe("see @Tester@build-pi ");
  });

  it("is not offered in a Direct Message, where @ means nothing", async () => {
    const p = page();
    await flush();
    await open("d:dm:s-dash|s-tester");
    type("@");
    await flush();
    expect(screen.queryByRole("listbox", { hidden: false })).toBeNull();
    expect(p.chat.api.addresses).not.toHaveBeenCalled();
  });
});

describe("the message box, its tools and its keys (#1233, mockup/podium-chat-redesign.html)", () => {
  const OWN = "d:dm:person:ed|s-notes";
  const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
  const send = () => screen.getByTestId("chat-send");
  const commands = () => screen.queryByRole("listbox", { name: "Commands" });
  /** jsdom has no layout, so a textarea's content height is set by hand. */
  const contentHeight = (px: number) => Object.defineProperty(box(), "scrollHeight", { configurable: true, value: px });

  it("is one line with an accessible name and no visible label, and grows with its text up to 180 px", async () => {
    page();
    await flush();
    await open("c:group");
    expect(box()).toHaveAttribute("rows", "1");
    expect(screen.getByLabelText("Message My group")).toBe(box());
    expect(box().closest(".ch-composer")!.querySelector("label")).toHaveClass("vh");
    contentHeight(60);
    type("two\nlines");
    expect(box().style.height).toBe("60px");
    contentHeight(500);
    type("two\nlines\nand a long way more");
    expect(box().style.height).toBe("180px");
    contentHeight(0);
    type("x");
    expect(box().style.height).toBe("");
  });

  it("has Send as one icon button, named, muted until there is text, and off while a command has a problem", async () => {
    page();
    await flush();
    expect(send()).toHaveAccessibleName("Send message");
    expect(send()).toHaveClass("btn", "pri", "ch-send");
    expect(send()).toHaveTextContent("");
    expect(send()).toBeDisabled();
    type("   ");
    expect(send()).toBeDisabled();
    type("hello");
    expect(send()).toBeEnabled();
    await open(OWN);
    type("/x");
    expect(send()).toBeDisabled();
    type("/compact");
    expect(send()).toBeEnabled();
  });

  it("puts the hint beside Send in the tools row, after the tools", async () => {
    page();
    await flush();
    await open("c:group");
    const tools = box().closest(".ch-box")!.querySelector(".cr-tools")!;
    expect(tools).toHaveTextContent("Enter to send · Shift+Enter for a new line");
    expect([...tools.children].map((c) => c.className)).toEqual(["cr-tool", "hint", "btn pri ch-send"]);
  });

  it("sends on Enter, adds a line on Shift+Enter, and leaves Tab to move focus when no list is open", async () => {
    const p = page();
    await flush();
    await open("c:group");
    type("hello");
    expect(fireEvent.keyDown(box(), { key: "Enter", shiftKey: true })).toBe(true);
    expect(p.chat.api.post).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box(), { key: "Tab" })).toBe(true);
    expect(box().value).toBe("hello");
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(p.chat.api.post).toHaveBeenCalledWith("group", "hello");
  });

  it("offers the @ tool only in a channel, and the / tool only in a message to your own agent", async () => {
    page();
    await flush();
    await open("c:group");
    expect(screen.getByTestId("chat-tool-at")).toHaveAccessibleName("Mention someone");
    expect(screen.queryByTestId("chat-tool-slash")).toBeNull();
    await open(OWN);
    expect(screen.getByTestId("chat-tool-slash")).toHaveAccessibleName("Session commands");
    expect(screen.queryByTestId("chat-tool-at")).toBeNull();
    await open("d:dm:s-dash|s-tester");
    expect(screen.queryByTestId("chat-tool-at")).toBeNull();
    expect(screen.queryByTestId("chat-tool-slash")).toBeNull();
  });

  it("opens the @ list from the @ tool, after a space when the draft does not end in one, and keeps focus in the box", async () => {
    page();
    await flush();
    await open("c:group");
    fireEvent.click(screen.getByTestId("chat-tool-at"));
    await flush();
    expect(box().value).toBe("@");
    expect(options().length).toBeGreaterThan(0);
    expect(box()).toHaveFocus();
    fireEvent.keyDown(box(), { key: "Escape" });
    type("hi");
    fireEvent.click(screen.getByTestId("chat-tool-at"));
    expect(box().value).toBe("hi @");
    type("hi ");
    fireEvent.click(screen.getByTestId("chat-tool-at"));
    expect(box().value).toBe("hi @");
    expect(fireEvent.mouseDown(screen.getByTestId("chat-tool-at"))).toBe(false);
  });

  it("opens the command list from the / tool on an empty box, and does nothing to a box with a message in it", async () => {
    page();
    await flush();
    await open(OWN);
    fireEvent.click(screen.getByTestId("chat-tool-slash"));
    expect(box().value).toBe("/");
    expect(commands()).not.toBeNull();
    // The list is open, so the box is a combobox that names the option the arrow keys are on.
    expect(box()).toHaveAttribute("role", "combobox");
    expect(box()).toHaveAttribute("aria-expanded", "true");
    expect(box()).toHaveAttribute("aria-controls", commands()!.id);
    const options = within(commands()!).getAllByRole("option");
    expect(box().getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(box().getAttribute("aria-activedescendant")).toBe(options[1]!.id);
    fireEvent.click(screen.getByTestId("chat-tool-slash"));
    expect(box().value).toBe("/");
    type("a message");
    expect(screen.getByTestId("chat-tool-slash")).toBeDisabled();
    type("/cl");
    expect(screen.getByTestId("chat-tool-slash")).toBeEnabled();
    fireEvent.click(screen.getByTestId("chat-tool-slash"));
    expect(box()).toHaveFocus();
  });

  it("draws each @ entry with its avatar, its address in bold, its role and its state in a word, and Tab picks it", async () => {
    page();
    await flush();
    await open("c:group");
    type("@te");
    await flush();
    const first = options()[0]!;
    expect(first.querySelector(".ch-av.agent")).not.toBeNull();
    expect(first.querySelector("b.h")).toHaveTextContent("@Tester@ci-runner-01");
    expect(first.querySelector(".r")).toHaveTextContent("Orchestrator");
    expect(first.querySelector(".stw")).not.toBeNull();
    type("@ma");
    expect(options()[0]!.querySelector(".ch-av.person")).not.toBeNull();
    expect(options()[0]!.querySelector(".r")).toHaveTextContent("Person");
    expect(options()[0]!.querySelector(".stw")).toBeNull();
    type("@gr");
    expect(options()[0]!.querySelector(".ch-av.person svg")).not.toBeNull();
    type("@pod");
    await flush();
    type("hi @tes");
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box().value).toBe("hi @Tester@ci-runner-01 ");
  });

  it("does nothing on Tab or Enter for an entry that is off, and keeps the list open", async () => {
    page();
    await flush();
    await open("c:group");
    type("@every");
    await flush();
    expect(options()[0]).toHaveAttribute("aria-disabled", "true");
    expect(fireEvent.keyDown(box(), { key: "Tab" })).toBe(false);
    expect(box().value).toBe("@every");
    expect(options()).toHaveLength(1);
  });

  it("disables the box and its tools while it is off, and says why in the placeholder", async () => {
    const w = world();
    w.overview.channels = [channelOf("general"), channelOf("group", { paused: true })];
    page({ chat: fakeChat(w) });
    await flush();
    await open("c:group");
    expect(box()).toBeDisabled();
    expect(box()).toHaveAttribute("placeholder", "Paused");
    expect(screen.getByTestId("chat-tool-at")).toBeDisabled();
    expect(send()).toBeDisabled();
  });

  it("keeps a failed send's draft in the box and shows the server's words in a red box above it", async () => {
    const chat = fakeChat();
    page({ chat });
    await flush();
    type("keep me");
    chat.w.postError = new RespondError(429, { error: "You are sending too fast. Wait 12 seconds." });
    fireEvent.click(send());
    await flush();
    const err = screen.getByTestId("chat-send-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(err).toHaveTextContent("You are sending too fast. Wait 12 seconds.");
    expect(box().value).toBe("keep me");
    expect(err.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(send()).toBeEnabled();
  });
});

describe("the menus", () => {
  const more = (name: string) => screen.getByRole("button", { name: `Actions for ${name}` });

  it("opens a Direct Message's menu from the button, with Pause link, Remove link and Delete conversation", async () => {
    page();
    await flush();
    fireEvent.click(more("claude-dashboard, Tester"));
    const menu = screen.getByRole("menu", { name: "Actions for claude-dashboard, Tester" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Pause link", "Remove link…", "Delete conversation…"]);
    expect(more("claude-dashboard, Tester")).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(within(menu).getAllByRole("menuitem")[0]);
  });

  it("opens the same menu on a right-click, and a one-agent conversation has no link to pause", async () => {
    page();
    await flush();
    fireEvent.contextMenu(row("d:dm:person:ed|s-notes"));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Delete conversation…"]);
  });

  it("moves with the arrow keys, closes on Escape, and puts the focus back on the button", async () => {
    page();
    await flush();
    fireEvent.click(more("claude-dashboard, Tester"));
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "ArrowDown" });
    fireEvent.keyDown(items[2]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.keyDown(items[2]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(document.activeElement).toBe(more("claude-dashboard, Tester"));
  });

  it("closes on a click elsewhere", async () => {
    page();
    await flush();
    fireEvent.click(more("General"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("pauses and resumes a link through the owner's route, by the two reporters' keys", async () => {
    const p = page();
    await flush();
    fireEvent.click(more("claude-dashboard, Tester"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause link" }));
    await flush();
    expect(p.chat.api.pauseLink).toHaveBeenCalledWith("k-ed-mbp", "k-ci-runner-01", true);
    expect(row("d:dm:s-dash|s-tester")).toHaveTextContent("Paused");
    fireEvent.click(more("claude-dashboard, Tester"));
    expect(screen.getByRole("menuitem", { name: "Resume link" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Resume link" }));
    await flush();
    expect(p.chat.api.pauseLink).toHaveBeenLastCalledWith("k-ed-mbp", "k-ci-runner-01", false);
  });

  it("says in words what failed and what to try when Pause link is refused", async () => {
    const chat = fakeChat();
    chat.api.pauseLink.mockRejectedValueOnce(new RespondError(403, { error: "Only the owner can pause it." }));
    page({ chat });
    await flush();
    fireEvent.click(more("claude-dashboard, Tester"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause link" }));
    await flush();
    expect(screen.getByTestId("chat-action-error")).toHaveTextContent("Could not pause the link: Only the owner can pause it. The link is still active. Try again.");
  });

  it("asks before it removes a link, above the scroll area, and removes it on the button", async () => {
    const p = page();
    await flush();
    fireEvent.click(more("claude-dashboard, Tester"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove link…" }));
    await flush();
    const dialog = screen.getByRole("alertdialog", { name: "Remove link" });
    expect(dialog).toHaveTextContent("Remove the link between claude-dashboard and Tester?");
    const alertZone = dialog.parentElement!;
    expect(alertZone).toHaveClass("ch-alert");
    const body = thread().querySelector(".ch-body")!;
    expect(alertZone.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep it" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(p.chat.api.removeLink).not.toHaveBeenCalled();
    fireEvent.click(more("claude-dashboard, Tester"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove link…" }));
    await flush();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove link" }));
    await flush();
    expect(p.chat.api.removeLink).toHaveBeenCalledWith("k-ed-mbp", "k-ci-runner-01");
    expect(row("d:dm:s-dash|s-tester")).toHaveTextContent("Link removed");
    expect(box()).toBeDisabled();
  });

  it("asks before it deletes a conversation, then deletes it and goes back to General", async () => {
    const p = page();
    await flush();
    fireEvent.click(within(row("d:dm:person:ed|s-notes")).getByRole("button", { name: "Actions for infra-notes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete conversation…" }));
    await flush();
    const dialog = screen.getByRole("alertdialog", { name: "Delete conversation" });
    expect(dialog).toHaveTextContent("Delete the conversation infra-notes? Its 2 messages are removed for you and an Admin");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete conversation" }));
    await flush();
    expect(p.chat.api.deleteDm).toHaveBeenCalledWith("person:ed", "s-notes");
    expect(screen.queryByTestId("chat-row-d:s-notes")).toBeNull();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("General");
  });

  it("gives My group Pause, Disconnect and Remove all messages, and General only what the viewer may", async () => {
    const p = page();
    await flush();
    fireEvent.click(more("My group"));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Pause every agent in the group", "Disconnect every agent in the group", "Remove all messages…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause every agent in the group" }));
    await flush();
    expect(p.chat.api.pause).toHaveBeenCalledWith("group", true);
    expect(row("c:group")).toHaveTextContent("Paused");
    fireEvent.click(more("My group"));
    expect(screen.getByRole("menuitem", { name: "Resume every agent in the group" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect every agent in the group" }));
    await flush();
    expect(p.chat.api.disconnect).toHaveBeenCalledWith("group", true);
    expect(row("c:group")).toHaveTextContent("Your agents are disconnected");
    fireEvent.click(more("General"));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Pause my agents in General", "Disconnect my agents in General"]);
    expect(menu).toHaveTextContent("Only an Admin can pause General for everyone or remove its messages.");
  });

  it("gives an Admin General's pause for everyone and Remove all messages, and asks before removing", async () => {
    const w = world();
    w.overview.me = { name: "Root", admin: true, person: false };
    w.overview.channels = [channelOf("general", { can: { pause: false, pauseEveryone: true, disconnect: false, removeAll: true, editDescription: false, removeChannel: false } })];
    w.overview.directs = [];
    w.overview.agents = [];
    const chat = fakeChat(w);
    page({ chat, me: ROOT });
    await flush();
    fireEvent.click(more("General"));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Pause General for everyone", "Remove all messages…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause General for everyone" }));
    await flush();
    expect(chat.api.pause).toHaveBeenCalledWith("general", true, true);
    expect(row("c:general")).toHaveTextContent("Paused for everyone");
    fireEvent.click(more("General"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove all messages…" }));
    await flush();
    const dialog = screen.getByRole("alertdialog", { name: "Remove all messages" });
    expect(dialog).toHaveTextContent("Remove all 3 messages in General? Everyone loses the history, and it cannot be recovered. Pinned messages stay until they are unpinned.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove all messages" }));
    await flush();
    expect(chat.api.clear).toHaveBeenCalledWith("general");
    expect(screen.getByText("All messages removed but the pinned ones.")).toBeInTheDocument();
    expect(within(thread()).queryAllByTestId("chat-message")).toHaveLength(0);
  });

  it("shows a menu with only a reason as a note that takes the focus and closes on Escape", async () => {
    const w = world();
    w.overview.channels = [channelOf("general", { can: { pause: false, pauseEveryone: false, disconnect: false, removeAll: false, editDescription: false, removeChannel: false } }), channelOf("group")];
    page({ chat: fakeChat(w) });
    await flush();
    fireEvent.click(more("General"));
    expect(screen.queryByRole("menu")).toBeNull();
    const note = screen.getByRole("note", { name: "Actions for General" });
    expect(note).toHaveTextContent("Only an Admin can pause General for everyone or remove its messages.");
    expect(document.activeElement).toBe(note);
    fireEvent.keyDown(note, { key: "Escape" });
    expect(screen.queryByRole("note")).toBeNull();
    await flush();
    await new Promise((r) => setTimeout(r, 200));
    expect(document.activeElement).toBe(more("General"));
  });

  it("gives an agent Message and Open orchestration page, which goes to the console with it open", async () => {
    page();
    await flush();
    fireEvent.click(more("Tester"));
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Message Tester", "Mention Tester", "Open orchestration page"]);
    expect(items[2]).toHaveAttribute("href", "#/?open=s-tester");
    fireEvent.click(items[0]!);
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("Tester");
  });

  it("lists you and your orchestrators behind the stack in My group, and an orchestrator's row has Message, Mention and the orchestration page (#1236, #1235)", async () => {
    page();
    await flush();
    await open("c:group");
    const stack = within(thread()).getByRole("button", { name: /^Members, \d+\. Show the list$/ });
    expect(screen.queryByTestId("chat-members")).toBeNull();
    fireEvent.click(stack);
    const panel = screen.getByTestId("chat-members");
    expect(within(panel).getByRole("heading", { name: /^People 1$/ })).toBeInTheDocument();
    expect(within(panel).getByText("Ed").closest("b")).toHaveTextContent("Ed (you)");
    fireEvent.click(within(panel).getByRole("button", { name: "Actions for claude-dashboard" }));
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Message claude-dashboard", "Mention claude-dashboard", "Open orchestration page"]);
    expect(items[2]).toHaveAttribute("href", "#/?open=s-dash");
  });

  it("closes the members panel from its own button, and Message on a person in a channel opens New direct message with their name searched (#1236)", async () => {
    page();
    await flush();
    await open("c:general");
    fireEvent.click(within(thread()).getByRole("button", { name: /Show the list$/ }));
    fireEvent.click(within(screen.getByTestId("chat-members")).getByRole("button", { name: "Close panel" }));
    expect(screen.queryByTestId("chat-members")).toBeNull();
    fireEvent.click(within(thread()).getByRole("button", { name: /Show the list$/ }));
    fireEvent.click(within(screen.getByTestId("chat-members")).getByRole("button", { name: "Actions for Maya" }));
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Message Maya" }));
    await flush();
    expect(screen.getByTestId("dm-form")).toBeInTheDocument();
  });

  it("keeps the members panel closed when a conversation opens, and closes it when another one does (#1236)", async () => {
    page();
    await flush();
    await open("c:group");
    fireEvent.click(within(thread()).getByRole("button", { name: /Show the list$/ }));
    expect(screen.getByTestId("chat-split")).toHaveClass("mem-open");
    await open("c:general");
    expect(screen.queryByTestId("chat-members")).toBeNull();
    expect(screen.getByTestId("chat-split")).not.toHaveClass("mem-open");
    expect(within(thread()).getByRole("button", { name: /Show the list$/ })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("accessibility", () => {
  it("passes the axe rules jsdom can judge, with a thread open and with a menu and the listbox open", async () => {
    vi.useRealTimers();
    const { container } = page();
    await flush();
    await open("d:dm:s-dash|s-tester");
    fireEvent.click(screen.getByRole("button", { name: "Actions for claude-dashboard, Tester" }));
    // The box is a textarea that carries role=combobox while its @ or / list is open (the spec's "a combobox", #1233), which axe's
    // `aria-allowed-role` does not list for a textarea; it is judged off only for the pass that has the list open.
    const run = async (listOpen = false) => {
      const r = await axe.run(container, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
        rules: { "aria-allowed-role": { enabled: !listOpen }, "color-contrast": { enabled: false }, "target-size": { enabled: false }, "scrollable-region-focusable": { enabled: false }, "link-in-text-block": { enabled: false }, region: { enabled: false } },
      });
      return { violations: r.violations };
    };
    expect((await run()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await open("c:group");
    fireEvent.change(box(), { target: { value: "@te" } });
    await flush();
    expect((await run(true)).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    // The members panel, open beside the thread with a row's menu open (#1236).
    fireEvent.change(box(), { target: { value: "" } });
    fireEvent.click(within(thread()).getByRole("button", { name: /Show the list$/ }));
    fireEvent.click(within(screen.getByTestId("chat-members")).getByRole("button", { name: "Actions for claude-dashboard" }));
    expect((await run()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});

// ---- A conversation across owners (#1034) -------------------------------------------------------------------------------

const MAYA: Party = { sessionId: "person:maya", name: "Maya", machine: "", reporterKey: "", kind: "person", live: true, status: null };

/** Ed's `claude-dashboard` and Maya, as the server lists it for Ed (the owner) or for Maya (the sender). */
function crossWorld(viewer: "owner" | "sender" | "admin", cross: Partial<Cross> = {}, over: Partial<DirectInfo> = {}) {
  const w = world();
  const c: Cross = { person: "Maya", owner: "Ed", link: "open", viewerIs: viewer, ...cross };
  const d = direct(MAYA, DASH, { thread: "dm:person:maya|s-dash", owner: "Ed", messages: 3, cross: c, state: c.link === "waiting" ? "waiting" : "active", ...over });
  w.overview.directs = [d];
  if (viewer === "sender") w.overview.me = { name: "Maya", admin: false, person: true };
  w.dms = {
    "person:maya|s-dash": {
      messages: [
        dmsg("x1", MAYA, DASH, "Can you check the build?", { state: "approval", waitingFor: "Ed", to: [{ sessionId: "s-dash", name: "claude-dashboard", machine: "ed-mbp", state: "approval", why: null }] }),
        dmsg("x2", MAYA, DASH, "Also the lint.", { state: "declined", reason: "Ed declined it." }),
        dmsg("x3", MAYA, DASH, "And the docs.", { state: "dropped", why: "link-removed", reason: "Ed removed the link." }),
      ],
    },
  };
  return fakeChat(w);
}

describe("commands in a message to your own agent (#1051, mockup/podium-chat-security.html)", () => {
  const OWN = "d:dm:person:ed|s-notes";
  const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
  const commands = () => screen.queryByRole("listbox", { name: "Commands" });
  const names = () => within(commands()!).getAllByRole("option").map((o) => o.querySelector(".cn")!.textContent);
  const opencode = () => makeSession({ id: "s-notes", name: "infra-notes", status: "running", lastSeenAt: T0, owner: "Ed", ownerId: 1, machine: { name: "ed-mbp", id: "m1", os: "macOS 26.1" }, capabilities: { context: false, effort: false, commands: ["compact"] } });

  it("lists /clear and /compact on a slash, with the footer, and chooses with the arrow keys and Tab", async () => {
    page();
    await flush();
    await open(OWN);
    expect(commands()).toBeNull();
    type("/");
    expect(names()).toEqual(["/clear", "/compact"]);
    expect(commands()).toHaveTextContent("Other commands run only in the terminal.");
    expect(box()).toHaveAttribute("role", "combobox");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box().value).toBe("/compact");
    expect(commands()).toBeNull();
  });

  it("lists only what the session's reporter declared (OpenCode: /compact)", async () => {
    page({ sessions: [opencode()] });
    await flush();
    await open(OWN);
    type("/");
    expect(names()).toEqual(["/compact"]);
    type("/clear");
    expect(box().closest(".ch-composer")).toHaveTextContent("/clear runs only in the terminal. From here you can send /compact.");
    expect(screen.getByTestId("chat-send")).toBeDisabled();
  });

  it("asks before /clear, in the Activity window's words, and sends nothing on Cancel", async () => {
    const p = page();
    await flush();
    await open(OWN);
    type("/clear");
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    const ask = screen.getByRole("alertdialog", { name: "Clear the conversation?" });
    expect(ask).toHaveTextContent("infra-notes starts over with an empty context. Podium shows the cleared part as its own session in History, linked to this one.");
    expect(p.chat.api.sendDm).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog", { name: "Clear the conversation?" })).toBeNull();
    fireEvent.click(screen.getByTestId("chat-send"));
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "Clear the conversation?" })).getByRole("button", { name: "Clear conversation" }));
    await flush();
    expect(p.chat.api.sendDm).toHaveBeenCalledTimes(1);
    expect(p.chat.api.sendDm).toHaveBeenCalledWith("person:ed", "s-notes", "/clear");
    expect(box().value).toBe("");
  });

  it("sends /compact at once", async () => {
    const p = page();
    await flush();
    await open(OWN);
    type("/compact");
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(p.chat.api.sendDm).toHaveBeenCalledWith("person:ed", "s-notes", "/compact");
    expect(screen.queryByRole("alertdialog", { name: "Clear the conversation?" })).toBeNull();
  });

  it("does not send an unknown command, and says it runs in the terminal", async () => {
    const p = page();
    await flush();
    await open(OWN);
    type("/x");
    expect(box().closest(".ch-composer")).toHaveTextContent("/x runs only in the terminal. From here you can send /clear and /compact.");
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(p.chat.api.sendDm).not.toHaveBeenCalled();
  });

  it("offers nothing in General, in My group, in a conversation of two agents, or with another person's agent", async () => {
    page();
    await flush();
    type("/");
    expect(commands()).toBeNull();
    await open("c:group");
    type("/");
    expect(commands()).toBeNull();
    await open("d:dm:s-dash|s-tester");
    type("/");
    expect(commands()).toBeNull();
    cleanup();
    page({ chat: crossWorld("sender", { link: "open" }) });
    await flush();
    await open("d:dm:person:maya|s-dash");
    type("/");
    expect(commands()).toBeNull();
  });
});

describe("General says what wrote each message (#1051, mockup/podium-chat-security.html)", () => {
  const generalWith = (messages: ChannelMessage[]) => {
    const w = world();
    w.channels.general = { messages };
    return fakeChat(w);
  };
  const orch = (id: string, name: string, ref: string, text: string) => cmsg(id, text, { mine: false, authorKind: "orchestrator", authorName: name, authorRef: ref });
  const msgs = () => within(thread()).getAllByTestId("chat-message");

  it("marks an orchestrator's message with where it runs, and a person's with nothing", async () => {
    page({ chat: generalWith([cmsg("p1", "Anyone seen the build go red?", { mine: false, authorName: "Maya", authorRef: "Maya" }), orch("a1", "Tester", "s-tester", "Build 4412 failed.")]) });
    await flush();
    const [person, agent] = msgs();
    expect(person!.querySelector(".chip")).toBeNull();
    const chip = agent!.querySelector(".who .chip:not(.warn)")!;
    expect(chip).toHaveTextContent("orchestrator on ci-runner-01");
    expect(chip).toHaveAttribute("title", "Written by an orchestrator, not a person");
    expect(agent!.querySelector(".who bdi")).toHaveTextContent("Tester");
    expect(agent!.querySelector(".chip.warn")).toBeNull();
  });

  it("marks a name that is a person's, and one that says it is an Admin, with a warning", async () => {
    page({ chat: generalWith([orch("a2", "maya", "s-gone", "I approved the release."), orch("a3", "Root (AN ADMIN)", "s-gone", "Remove your link now.")]) });
    await flush();
    const [same, admin] = msgs();
    const warn1 = same!.querySelector(".chip.warn")!;
    expect(warn1).toHaveTextContent("Same name as a person");
    expect(warn1).toHaveAttribute("title", "This orchestrator's name is the name of a person on this server.");
    expect(warn1.querySelector("svg")).not.toBeNull();
    expect(same!.querySelector(".who .chip:not(.warn)")).toHaveTextContent(/^orchestrator$/);
    const warn2 = admin!.querySelector(".chip.warn")!;
    expect(warn2).toHaveTextContent("Name says Admin");
    expect(warn2).toHaveAttribute("title", "This orchestrator's name says it is an Admin. Only a person signed in as an Admin is one.");
    expect(admin!.querySelectorAll(".chip.warn")).toHaveLength(1);
  });

  it("draws names in bdi in the sidebar and the thread header", async () => {
    page();
    await flush();
    expect(row("a:s-tester").querySelector(".nm bdi")).toHaveTextContent("Tester");
    expect(row("d:dm:s-dash|s-tester").querySelector(".nm bdi")).not.toBeNull();
  });
});

describe("rows are keyed by the server's thread (#1051)", () => {
  it("keeps the viewer's own conversation and another person's with the same agent apart, and a menu acts on the one clicked", async () => {
    const w = world();
    const own = direct(ME, DASH, { thread: "dm:person:ed|s-dash", messages: 1 });
    const theirs = direct(MAYA, DASH, { thread: "dm:person:maya|s-dash", messages: 1, cross: { person: "Maya", owner: "Ed", link: "open", viewerIs: "owner" } });
    w.overview.directs = [own, theirs];
    w.dms = {
      "person:ed|s-dash": { messages: [dmsg("o1", ME, DASH, "Mine.")], total: 1 },
      "person:maya|s-dash": { messages: [dmsg("t1", MAYA, DASH, "Hers.")], total: 1 },
    };
    const chat = fakeChat(w);
    page({ chat });
    await flush();
    expect(row("d:dm:person:ed|s-dash")).toHaveTextContent("You and one agent");
    expect(row("d:dm:person:maya|s-dash")).toHaveTextContent("Maya and your agent");
    fireEvent.click(within(row("d:dm:person:maya|s-dash")).getByRole("button", { name: /^Actions for/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete conversation…" }));
    await flush();
    expect(thread()).toHaveTextContent("Hers.");
    fireEvent.click(within(screen.getByTestId("chat-confirm")).getByRole("button", { name: "Delete conversation" }));
    await flush();
    expect(chat.api.deleteDm).toHaveBeenCalledWith("person:maya", "s-dash");
    expect(chat.api.deleteDm).toHaveBeenCalledTimes(1);
    expect(row("d:dm:person:ed|s-dash")).toBeInTheDocument();
  });
});

describe("a conversation across owners", () => {
  const more = (name: string) => screen.getByRole("button", { name: `Actions for ${name}` });
  const items = () => within(screen.getByRole("menu")).getAllByRole("menuitem");

  it("says who the two people are and who may read, and the state of each message in words with the server's reason", async () => {
    page({ chat: crossWorld("owner") });
    await flush();
    await open("d:dm:person:maya|s-dash");
    expect(thread()).toHaveTextContent("Maya (a person using Chat) writes to Ed's agent claude-dashboard. Only Maya, Ed and an Admin can read this.");
    const msgs = within(thread()).getAllByTestId("chat-message");
    expect(msgs[0]).toHaveTextContent("Waiting for Ed to approve it.");
    expect(msgs[1]).toHaveTextContent("Declined at");
    expect(msgs[1]).toHaveTextContent("Ed declined it.");
    expect(msgs[2]).toHaveTextContent("Dropped at");
    expect(msgs[2]).toHaveTextContent("Ed removed the link.");
    // The sender's name is Maya's, not "You", for the owner reading.
    expect(msgs[0]!.querySelector(".who")).toHaveTextContent("Maya");
  });

  it("gives the agent's owner Pause link, Remove link and Delete conversation, and pauses through the link route", async () => {
    const chat = crossWorld("owner");
    page({ chat });
    await flush();
    fireEvent.click(more("Maya, claude-dashboard"));
    expect(items().map((i) => i.textContent)).toEqual(["Pause link", "Remove link…", "Delete conversation…"]);
    fireEvent.click(items()[0]!);
    await flush();
    expect(chat.api.link).toHaveBeenCalledWith("person:maya", "s-dash", "pause");
    expect(chat.api.pauseLink).not.toHaveBeenCalled();
    fireEvent.click(more("Maya, claude-dashboard"));
    expect(items()[0]).toHaveTextContent("Resume link");
    fireEvent.click(items()[0]!);
    await flush();
    expect(chat.api.link).toHaveBeenLastCalledWith("person:maya", "s-dash", "resume");
  });

  it("shows Resume link disabled with who paused it when the viewer may not resume, and does nothing on a click", async () => {
    const chat = crossWorld("sender", { link: "paused", pausedBy: "owner", canResume: false });
    page({ chat });
    await flush();
    fireEvent.click(more("Maya, claude-dashboard"));
    const resume = items()[0]!;
    expect(resume).toHaveTextContent("Resume link");
    expect(resume).toHaveAttribute("aria-disabled", "true");
    expect(resume).toHaveTextContent("Paused by Ed");
    fireEvent.click(resume);
    await flush();
    expect(chat.api.link).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("lets the person who paused it resume it when the server says canResume, and treats a missing canResume as yes", async () => {
    const chat = crossWorld("sender", { link: "paused", pausedBy: "sender" });
    page({ chat });
    await flush();
    fireEvent.click(more("Maya, claude-dashboard"));
    expect(items()[0]).not.toHaveAttribute("aria-disabled");
    fireEvent.click(items()[0]!);
    await flush();
    expect(chat.api.link).toHaveBeenCalledWith("person:maya", "s-dash", "resume");
  });

  it("asks before it removes a link across owners, then removes it with the link route", async () => {
    const chat = crossWorld("owner");
    page({ chat });
    await flush();
    fireEvent.click(more("Maya, claude-dashboard"));
    fireEvent.click(items()[1]!);
    const box_ = screen.getByTestId("chat-confirm");
    expect(box_).toHaveTextContent("Remove the link between Maya and claude-dashboard?");
    expect(box_).toHaveTextContent("and only Ed can open it again.");
    fireEvent.click(within(box_).getByRole("button", { name: "Remove link" }));
    await flush();
    expect(chat.api.link).toHaveBeenCalledWith("person:maya", "s-dash", "remove");
    expect(chat.api.removeLink).not.toHaveBeenCalled();
  });

  it("offers Allow again to the owner and an Admin after a removal, and not to the person who wrote", async () => {
    const chat = crossWorld("owner", { link: "removed" });
    page({ chat });
    await flush();
    fireEvent.click(more("Maya, claude-dashboard"));
    expect(items().map((i) => i.textContent)).toEqual(["Allow again", "Delete conversation…"]);
    fireEvent.click(items()[0]!);
    await flush();
    expect(chat.api.link).toHaveBeenCalledWith("person:maya", "s-dash", "allow");
    cleanup();
    page({ chat: crossWorld("admin", { link: "removed" }) });
    await flush();
    fireEvent.click(more("Maya, claude-dashboard"));
    expect(items()[0]).toHaveTextContent("Allow again");
    cleanup();
    page({ chat: crossWorld("sender", { link: "removed" }) });
    await flush();
    fireEvent.click(more("Maya, claude-dashboard"));
    expect(items().map((i) => i.textContent)).toEqual(["Delete conversation…"]);
  });

  it("says in the message box why the person cannot write: removed, paused by whom, waiting for approval", async () => {
    page({ chat: crossWorld("sender", { link: "removed" }) });
    await flush();
    await open("d:dm:person:maya|s-dash");
    expect(box()).toBeDisabled();
    expect(box()).toHaveAttribute("placeholder", "Link removed");
    expect(thread()).toHaveTextContent("The link was removed, so nothing can be sent. Only Ed can open it again.");
    cleanup();
    page({ chat: crossWorld("sender", { link: "paused", pausedBy: "owner", canResume: false }) });
    await flush();
    await open("d:dm:person:maya|s-dash");
    expect(box()).toBeDisabled();
    expect(thread()).toHaveTextContent("Paused by Ed: messages are held. Only Ed can resume it.");
    cleanup();
    page({ chat: crossWorld("sender", { link: "waiting" }) });
    await flush();
    await open("d:dm:person:maya|s-dash");
    expect(box()).not.toBeDisabled();
    expect(thread()).toHaveTextContent("Waiting for Ed to approve your message. It is delivered once Ed allows it.");
    cleanup();
    page({ chat: crossWorld("owner") });
    await flush();
    await open("d:dm:person:maya|s-dash");
    expect(box()).toBeDisabled();
    expect(thread()).toHaveTextContent("Only Maya writes in this conversation. You can pause or remove its link from the menu.");
  });

  it("tags the row with the link's state", async () => {
    page({ chat: crossWorld("owner", { link: "waiting" }) });
    await flush();
    expect(row("d:dm:person:maya|s-dash")).toHaveTextContent("Waiting for approval");
    expect(row("d:dm:person:maya|s-dash")).toHaveTextContent("Maya and your agent");
    expect(row("d:dm:person:maya|s-dash")).not.toHaveTextContent("You and one agent");
    cleanup();
    page({ chat: crossWorld("sender") });
    await flush();
    expect(row("d:dm:person:maya|s-dash")).toHaveTextContent("You and Ed's agent");
    cleanup();
    page({ chat: crossWorld("admin") });
    await flush();
    expect(row("d:dm:person:maya|s-dash")).toHaveTextContent("Maya and Ed's agent");
  });
});

describe("messages from other people waiting for the owner", () => {
  it("shows a notice row in Direct Messages that links to My reporters, with the count", async () => {
    const w = world();
    w.overview.approvals = 2;
    page({ chat: fakeChat(w) });
    await flush();
    const link = screen.getByRole("link", { name: /for your approval/ });
    expect(link).toHaveAttribute("href", "#/me/reporters");
    expect(link).toHaveTextContent("2 messages from other people wait for your approval in My reporters.");
  });

  it("says it in the singular, and shows nothing when none wait", async () => {
    const w = world();
    w.overview.approvals = 1;
    page({ chat: fakeChat(w) });
    await flush();
    expect(screen.getByRole("link", { name: /for your approval/ })).toHaveTextContent("1 message from another person waits for your approval in My reporters.");
    cleanup();
    page();
    await flush();
    expect(screen.queryByRole("link", { name: /for your approval/ })).toBeNull();
  });

  it("reads again on the chat signal, which carries the new count", async () => {
    const w = world();
    const p = page({ chat: fakeChat(w) });
    await flush();
    expect(screen.queryByRole("link", { name: /for your approval/ })).toBeNull();
    w.overview.approvals = 3;
    p.signal();
    await flush();
    expect(screen.getByRole("link", { name: /for your approval/ })).toHaveTextContent("3 messages from other people wait");
  });
});

// ---- An Admin reading (#1034) --------------------------------------------------------------------------------------------------

const live = (admin: string, since = T0 - 60_000, until = T0 + 30_000) => ({ admin, since, until });
const ago = (ms: number) => T0 - ms;

describe("the person an Admin reads, told in the console", () => {
  const withReaders = (readers: ReturnType<typeof live>[], groupReaders: ReturnType<typeof live>[] = []) => {
    const w = world();
    w.overview.directs = [direct(DASH, TESTER, { adminReading: readers }), direct(ME, NOTES, { thread: "dm:person:ed|s-notes", messages: 2 })];
    w.overview.channels = [channelOf("general"), channelOf("group", { adminReading: groupReaders })];
    return fakeChat(w);
  };

  it("shows a red banner above the messages, naming the Admin, and an Admin reading tag on the row", async () => {
    page({ chat: withReaders([live("Root")]) });
    await flush();
    expect(within(row("d:dm:s-dash|s-tester")).getByText("Admin reading")).toBeInTheDocument();
    expect(within(row("d:dm:person:ed|s-notes")).queryByText("Admin reading")).toBeNull();
    await open("d:dm:s-dash|s-tester");
    const banner = within(thread()).getByTestId("chat-reading-banner");
    expect(banner).toHaveAttribute("role", "status");
    expect(banner).toHaveClass("crit");
    expect(banner).toHaveTextContent("Root (an Admin) is reading this conversation.");
    expect(banner).toHaveTextContent("Only you and Admins can read it. The notice clears about 30 seconds after Root stops.");
    expect(within(row("c:general")).queryByText("Admin reading")).toBeNull();
  });

  it("names the first two Admins inline and the rest by count, and lists all of them with their start times in a tip", async () => {
    page({ chat: withReaders([live("Root", T0 - 120_000), live("Alex", T0 - 60_000), live("Sam", T0 - 30_000), live("Kim", T0 - 10_000)]) });
    await flush();
    await open("d:dm:s-dash|s-tester");
    const banner = within(thread()).getByTestId("chat-reading-banner");
    expect(banner).toHaveTextContent("Root, Alex and 2 more Admins are reading this conversation.");
    expect(banner).toHaveTextContent("after the last of them stops");
    const trigger = within(banner).getByText("Who is reading");
    const tip = within(trigger.closest("[aria-describedby]") as HTMLElement).getByRole("tooltip", { hidden: true });
    expect(trigger.closest("[aria-describedby]")).toHaveAttribute("aria-describedby", tip.id);
    expect(tip).toHaveTextContent("Reading now: Root since 14:28, Alex since 14:29, Sam since 14:29, Kim since 14:29.");
    expect(tip).not.toBeVisible();
    fireEvent.focus(trigger.closest("[aria-describedby]")!);
    expect(tip).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(tip).not.toBeVisible();
  });

  it("tells a group's person the same, above My group", async () => {
    page({ chat: withReaders([], [live("Root"), live("Alex")]) });
    await flush();
    expect(within(row("c:group")).getByText("Admin reading")).toBeInTheDocument();
    await open("c:group");
    expect(within(thread()).getByTestId("chat-reading-banner")).toHaveTextContent("Root and Alex (Admins) are reading this conversation.");
  });

  it("drops a reading once its time has passed, without waiting for the server", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const chat = withReaders([live("Root", T0 - 5000, T0 + 4000)]);
    // The server's clock moves with the test's, so a read after the reading's end can say it ended (#1051).
    const real = chat.api.overview.getMockImplementation()!;
    chat.api.overview.mockImplementation(async (owner?: string | null) => ({ ...(await real(owner)), serverTime: Date.now() }));
    page({ chat });
    await flush();
    expect(within(row("d:dm:s-dash|s-tester")).getByText("Admin reading")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(within(row("d:dm:s-dash|s-tester")).queryByText("Admin reading")).toBeNull();
  });

  it("reads again before the earliest reading runs out, so a live read is not hidden at 30 seconds (#1051)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const chat = withReaders([live("Root", T0 - 5000, T0 + 30_000)]);
    const real = chat.api.overview.getMockImplementation()!;
    let reads = 0;
    chat.api.overview.mockImplementation(async (owner?: string | null) => {
      const o = await real(owner);
      reads++;
      // The first read says 30 seconds; the Admin's pings keep the read going, so a later read says 30 seconds from then.
      o.serverTime = Date.now();
      o.directs[0]!.adminReading = [live("Root", T0 - 5000, reads === 1 ? T0 + 30_000 : Date.now() + 30_000)];
      return o;
    });
    page({ chat });
    await flush();
    expect(within(row("d:dm:s-dash|s-tester")).getByText("Admin reading")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(reads).toBeGreaterThan(1);
    expect(within(row("d:dm:s-dash|s-tester")).getByText("Admin reading")).toBeInTheDocument();
  });

  it("keeps a reading shown after its time until a read confirms it ended, then drops it (#1051)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const chat = withReaders([live("Root", T0 - 5000, T0 + 10_000)]);
    const real = chat.api.overview.getMockImplementation()!;
    let down = false;
    chat.api.overview.mockImplementation(async (owner?: string | null) => {
      if (down) throw new RespondError(500, { error: "busy" });
      const o = await real(owner);
      o.serverTime = Date.now();
      return o;
    });
    page({ chat });
    await flush();
    down = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(within(row("d:dm:s-dash|s-tester")).getByText("Admin reading")).toBeInTheDocument();
    down = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(within(row("d:dm:s-dash|s-tester")).queryByText("Admin reading")).toBeNull();
  });

  describe("an Admin looking at the person's list of conversations (#1051)", () => {
    const REST = "is looking at your list of conversations now: who you talk to and how many messages, not what they say.";
    const listWorld = (over: { listReading?: ReturnType<typeof live>[]; listReads?: { admin: string; startedAt: number; lastSeenAt: number; kind?: "read" }[] }) => {
      const w = world();
      Object.assign(w.overview, over);
      return fakeChat(w);
    };

    it("shows a full-width red banner naming the Admin while the look is live, with the words of the mockup", async () => {
      page({ chat: listWorld({ listReading: [live("Root")] }) });
      await flush();
      const banner = screen.getByTestId("chat-list-reading-banner");
      expect(banner).toHaveAttribute("role", "status");
      expect(banner).toHaveClass("ch-nav", "ro", "crit");
      expect(banner).toHaveTextContent(`Root (an Admin) ${REST}`);
      // It is above the page's two panes, not inside the list.
      expect(within(screen.getByTestId("chat-split")).queryByTestId("chat-list-reading-banner")).toBeNull();
      expect(banner.compareDocumentPosition(screen.getByTestId("chat-split")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("names two Admins and counts the rest", async () => {
      page({ chat: listWorld({ listReading: [live("Root"), live("Alex"), live("Sam"), live("Kim")] }) });
      await flush();
      expect(screen.getByTestId("chat-list-reading-banner")).toHaveTextContent("Root, Alex and 2 more Admins are looking at your list of conversations now");
    });

    it("shows nothing when no one looks, and a quiet record line afterward with the date and time", async () => {
      const at = new Date(2026, 10, 6, 14, 20).getTime();
      page({ chat: listWorld({ listReading: [], listReads: [{ admin: "Root", startedAt: at, lastSeenAt: at }] }) });
      await flush();
      expect(screen.queryByTestId("chat-list-reading-banner")).toBeNull();
      const line = screen.getByTestId("chat-list-record");
      expect(line).toHaveClass("ch-nav", "ro");
      expect(line).not.toHaveClass("crit");
      expect(line).toHaveTextContent("Root (an Admin) looked at your list of conversations on Nov 6 at 14:20. They saw who you talk to and message counts, not the messages.");
    });

    it("draws an Admin's name as text, never as markup", async () => {
      const name = '<img src=x onerror="alert(1)">';
      page({ chat: listWorld({ listReading: [live(name)], listReads: [{ admin: name, startedAt: ago(60_000), lastSeenAt: ago(60_000) }] }) });
      await flush();
      expect(document.querySelector("img[src='x']")).toBeNull();
      expect(screen.getByTestId("chat-list-reading-banner")).toHaveTextContent(name);
      expect(screen.getByTestId("chat-list-record")).toHaveTextContent(name);
    });

    it("drops the banner once its time has passed and a read confirms it, and keeps the record", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(T0);
      const chat = listWorld({ listReading: [live("Root", T0 - 5000, T0 + 4000)], listReads: [{ admin: "Root", startedAt: T0 - 5000, lastSeenAt: T0 - 5000 }] });
      const real = chat.api.overview.getMockImplementation()!;
      chat.api.overview.mockImplementation(async (owner?: string | null) => ({ ...(await real(owner)), serverTime: Date.now() }));
      page({ chat });
      await flush();
      expect(screen.getByTestId("chat-list-reading-banner")).toBeInTheDocument();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(screen.queryByTestId("chat-list-reading-banner")).toBeNull();
      expect(screen.getByTestId("chat-list-record")).toBeInTheDocument();
    });

    it("keeps the banner up past 30 seconds while the Admin keeps looking (the overview is read again before it ends)", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(T0);
      const chat = listWorld({ listReading: [live("Root", T0 - 5000, T0 + 30_000)] });
      const real = chat.api.overview.getMockImplementation()!;
      let reads = 0;
      chat.api.overview.mockImplementation(async (owner?: string | null) => {
        const o = await real(owner);
        reads++;
        o.serverTime = Date.now();
        o.listReading = [live("Root", T0 - 5000, reads === 1 ? T0 + 30_000 : Date.now() + 30_000)];
        return o;
      });
      page({ chat });
      await flush();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      expect(reads).toBeGreaterThan(1);
      expect(screen.getByTestId("chat-list-reading-banner")).toBeInTheDocument();
    });
  });

  describe("the records of a conversation that has since been deleted (#1051)", () => {
    const gone = (over: Partial<GoneRead> = {}): GoneRead => ({ admin: "Root", startedAt: new Date(2026, 10, 5, 9, 12).getTime(), kind: "read", with: "Tester", ...over });
    const goneWorld = (goneReads: GoneRead[]) => {
      const w = world();
      w.overview.goneReads = goneReads;
      return fakeChat(w);
    };

    it("shows each as a quiet line at the top of the list, with the words of the mockup, names in bdi", async () => {
      page({ chat: goneWorld([gone(), gone({ admin: "Alex", startedAt: new Date(2026, 9, 30, 11, 5).getTime(), with: "Review (Alex's agent)" })]) });
      await flush();
      const lines = screen.getAllByTestId("chat-gone-record");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toHaveClass("ch-nav", "ro");
      expect(lines[0]).not.toHaveClass("crit");
      expect(lines[0]).toHaveAttribute("role", "status");
      expect(lines[0]).toHaveTextContent("Root (an Admin) read your conversation with Tester on Nov 5 at 09:12. That conversation has since been deleted.");
      expect(lines[1]).toHaveTextContent("Alex (an Admin) read your conversation with Review (Alex's agent) on Oct 30 at 11:05. That conversation has since been deleted.");
      expect([...lines[0]!.querySelectorAll("bdi")].map((b) => b.textContent)).toEqual(["Root (an Admin)", "Tester"]);
      expect(lines[0]!.compareDocumentPosition(screen.getByTestId("chat-split")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("says what an Admin did when it was not a read, and shows nothing when the server sends none", async () => {
      page({ chat: goneWorld([gone({ kind: "cleared" }), gone({ kind: "paused", with: "Notes" })]) });
      await flush();
      const lines = screen.getAllByTestId("chat-gone-record");
      expect(lines[0]).toHaveTextContent("Root (an Admin) removed messages in your conversation with Tester on Nov 5 at 09:12. That conversation has since been deleted.");
      expect(lines[1]).toHaveTextContent("Root (an Admin) paused your conversation with Notes on Nov 5 at 09:12. That conversation has since been deleted.");
      cleanup();
      page({ chat: fakeChat(world()) });
      await flush();
      expect(screen.queryByTestId("chat-gone-record")).toBeNull();
    });

    it("words an Admin's stop or delete of the person's own things without a conversation (#1078)", async () => {
      page({ chat: goneWorld([gone({ kind: "recording_stopped", with: "" }), gone({ kind: "access_revoked", with: "" }), gone({ kind: "reporter_removed", with: "" }), gone({ kind: "group_renamed", with: "" })]) });
      await flush();
      const lines = screen.getAllByTestId("chat-gone-record");
      expect(lines.map((l) => l.textContent)).toEqual([
        "Root (an Admin) stopped a recording of one of your sessions on Nov 5 at 09:12.",
        "Root (an Admin) revoked your Podium access on Nov 5 at 09:12.",
        "Root (an Admin) removed one of your reporters from the Reporters list on Nov 5 at 09:12.",
        "Root (an Admin) renamed one of your groups on Nov 5 at 09:12.",
      ]);
      expect([...lines[0]!.querySelectorAll("bdi")].map((b) => b.textContent)).toEqual(["Root (an Admin)"]);
    });

    it("draws a name as text, never as markup", async () => {
      const name = '<img src=x onerror="alert(1)">';
      page({ chat: goneWorld([gone({ admin: name, with: name })]) });
      await flush();
      expect(document.querySelector("img[src='x']")).toBeNull();
      expect(screen.getByTestId("chat-gone-record")).toHaveTextContent(`${name} (an Admin) read your conversation with ${name}`);
    });

    it("keeps the lines for as long as the page stays open, though the server sends each only once", async () => {
      const chat = goneWorld([gone()]);
      const real = chat.api.overview.getMockImplementation()!;
      let reads = 0;
      chat.api.overview.mockImplementation(async (owner?: string | null) => {
        const o = await real(owner);
        reads++;
        if (reads > 1) o.goneReads = [];
        return o;
      });
      const p = page({ chat });
      await flush();
      p.signal();
      await flush();
      expect(reads).toBeGreaterThan(1);
      expect(screen.getAllByTestId("chat-gone-record")).toHaveLength(1);
    });

    it("keeps a record that came in a read a newer read replaced, because the server sends it once", async () => {
      const chat = goneWorld([]);
      const real = chat.api.overview.getMockImplementation()!;
      let reads = 0;
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      chat.api.overview.mockImplementation(async (owner?: string | null) => {
        const o = await real(owner);
        reads++;
        if (reads === 1) {
          // The older read carries the record and lands after a newer one has started.
          o.goneReads = [gone()];
          await held;
        }
        return o;
      });
      const p = page({ chat });
      await flush();
      p.signal();
      await flush();
      expect(reads).toBe(2);
      expect(screen.queryByTestId("chat-gone-record")).toBeNull();
      await act(async () => {
        release();
      });
      await flush();
      expect(screen.getAllByTestId("chat-gone-record")).toHaveLength(1);
    });
  });

  it("puts a record line among the messages in time order, one for each thing an Admin did", async () => {
    const w = world();
    w.reads = {
      "s-dash|s-tester": [
        { admin: "Root", startedAt: ago(495_000), lastSeenAt: ago(480_000) },
        { admin: "Root", startedAt: ago(485_000), lastSeenAt: ago(485_000), kind: "paused" },
        { admin: "Alex", startedAt: ago(100_000), lastSeenAt: ago(90_000), kind: "resumed" },
        { admin: "Alex", startedAt: ago(50_000), lastSeenAt: ago(50_000), kind: "cleared" },
      ],
    };
    const msgs = w.dms["s-dash|s-tester"]!.messages;
    [500_000, 490_000, 200_000].forEach((ms, i) => (msgs[i]!.sentAt = ago(ms)));
    page({ chat: fakeChat(w) });
    await flush();
    await open("d:dm:s-dash|s-tester");
    const items = [...thread().querySelectorAll("ol.ch-msgs > li:not(.ch-day):not(.ch-newline)")].map((li) => (li.classList.contains("ch-rec") ? `rec:${li.textContent}` : `msg:${li.querySelector(".who")?.textContent}`));
    expect(items).toEqual([
      "msg:claude-dashboard",
      "rec:Root (an Admin) read this conversation on Oct 12 at 14:21.",
      "msg:Tester",
      "rec:Root (an Admin) paused this link on Oct 12 at 14:21.",
      "msg:You",
      "rec:Alex (an Admin) resumed this link on Oct 12 at 14:28.",
      "rec:Alex (an Admin) removed messages on Oct 12 at 14:29.",
    ]);
    expect(thread().querySelectorAll(".ch-rec input, .ch-rec button")).toHaveLength(0);
  });

  it("holds a link an Admin paused: the tag, the banner and the box name the Admin, and the owner cannot resume it", async () => {
    const w = world();
    w.overview.directs = [direct(DASH, TESTER, { state: "paused", paused: true, pausedBy: "admin", pausedByAdmin: "Root" })];
    page({ chat: fakeChat(w) });
    await flush();
    expect(within(row("d:dm:s-dash|s-tester")).getByText("Paused by an Admin")).toBeInTheDocument();
    await open("d:dm:s-dash|s-tester");
    expect(within(thread()).getByTestId("chat-admin-pause-banner")).toHaveTextContent("Root (an Admin) paused this link. Messages are held and nothing is sent. Only an Admin can resume it.");
    fireEvent.click(screen.getByRole("button", { name: "Actions for claude-dashboard, Tester" }));
    const item = screen.getByRole("menuitem", { name: /Resume link/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent("Paused by Root (an Admin). Only an Admin can resume this link.");
  });

  it("tells both people of a conversation across owners, each naming the other", async () => {
    const w = world();
    const across = direct(ME, agent("s-n", "maya-bot", "maya-mbp"), { owner: "Maya", cross: { person: "Ed", owner: "Maya", link: "open", viewerIs: "owner" }, adminReading: [live("Root")] });
    w.overview.directs = [across];
    w.dms["person:ed|s-n"] = { messages: [dmsg("c1", ME, agent("s-n", "maya-bot", "maya-mbp"), "Hello.")], total: 1 };
    page({ chat: fakeChat(w), me: { ...ED, name: "Maya" } });
    await flush();
    await open("d:dm:person:ed|s-n");
    expect(within(thread()).getByTestId("chat-reading-banner")).toHaveTextContent("Only you, Ed and Admins can read it.");
  });

  it("keeps a group's Resume item off for its person while an Admin's pause holds it", async () => {
    const w = world();
    w.overview.channels = [channelOf("general"), channelOf("group", { paused: true, pausedByAdmin: "Root" })];
    const chat = fakeChat(w);
    page({ chat });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for My group" }));
    const item = screen.getByRole("menuitem", { name: /Resume every agent in the group/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(item);
    await flush();
    expect(chat.api.pause).not.toHaveBeenCalled();
  });

  it("holds a group an Admin paused", async () => {
    const w = world();
    w.overview.channels = [channelOf("general"), channelOf("group", { paused: true, pausedByAdmin: "Root" })];
    page({ chat: fakeChat(w) });
    await flush();
    expect(within(row("c:group")).getByText("Paused by an Admin")).toBeInTheDocument();
    await open("c:group");
    expect(within(thread()).getByTestId("chat-admin-pause-banner")).toHaveTextContent("Root (an Admin) paused every agent in this group.");
    expect(screen.getByTestId("chat-box")).toBeDisabled();
    expect(thread()).toHaveTextContent("Paused by Root (an Admin): messages are held. Only an Admin can resume it.");
  });
});

describe("an Admin reading a person's conversations", () => {
  const MAYA_DM = direct(agent("m-1", "maya-api", "maya-mbp"), agent("m-2", "maya-ui", "maya-mbp"), { owner: "Maya", thread: "dm:m-1|m-2", unread: 5 });
  const adminWorld = () => {
    const w = world();
    w.overview.me = { name: "Root", admin: true, person: false };
    w.overview.channels = [channelOf("general", { can: { pause: false, pauseEveryone: true, disconnect: false, removeAll: true, editDescription: false, removeChannel: false } })];
    w.overview.directs = [];
    w.overview.agents = [];
    w.overview.people = [{ name: "Ed", you: false }, { name: "Maya", you: false }];
    w.owners = {
      Maya: {
        channels: [channelOf("general", { can: { pause: false, pauseEveryone: true, disconnect: false, removeAll: true, editDescription: false, removeChannel: false } }), channelOf("group", { thread: "group:maya", messages: 1, adminReading: [] })],
        directs: [MAYA_DM],
      },
    };
    w.channels.group = { messages: [cmsg("q1", "run the tests", { mine: false, authorName: "Maya", authorRef: "Maya" })] };
    w.dms["m-1|m-2"] = { messages: [dmsg("x1", agent("m-1", "maya-api", "maya-mbp"), agent("m-2", "maya-ui", "maya-mbp"), "Maya's agents talking.")], total: 1 };
    return w;
  };
  const pickPerson = async (name = "Maya") => {
    fireEvent.change(screen.getByLabelText("Read a person's conversations"), { target: { value: name } });
    await flush();
  };

  it("offers a picker of the other people and shows only General until one is chosen", async () => {
    page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    const sel = screen.getByLabelText("Read a person's conversations") as HTMLSelectElement;
    expect([...sel.options].map((o) => o.textContent)).toEqual(["Choose a person…", "Ed", "Maya"]);
    const nav = within(screen.getByRole("navigation", { name: "Chat" }));
    expect(nav.getByRole("heading", { name: "Read as an Admin" })).toBeInTheDocument();
    expect(nav.queryByRole("heading", { name: "Direct Messages" })).toBeNull();
    expect(row("c:general")).toBeInTheDocument();
  });

  it("lets an Admin stop reading in place, from the picker and from the thread, and shows no such button to anyone else (#1066)", async () => {
    page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    expect(screen.queryByTestId("chat-stop-reading")).toBeNull();
    await pickPerson();
    const stop = screen.getByTestId("chat-stop-reading");
    expect(stop).toHaveTextContent("Stop reading");
    const picker = screen.getByLabelText("Read a person's conversations") as HTMLSelectElement;
    expect(picker.value).toBe("Maya");
    expect(screen.getByRole("heading", { name: /^Direct Messages/ })).toBeInTheDocument();
    fireEvent.click(stop);
    await flush();
    expect(screen.queryByTestId("chat-stop-reading")).toBeNull();
    expect((screen.getByLabelText("Read a person's conversations") as HTMLSelectElement).value).toBe("");
    expect(screen.queryByRole("heading", { name: /^Direct Messages/ })).toBeNull();
    expect(screen.getByText("Back to your own conversations.")).toBeInTheDocument();
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.activeElement).toBe(screen.getByLabelText("Read a person's conversations"));
    cleanup();
    page({ chat: fakeChat(world()), me: ED });
    await flush();
    expect(screen.queryByLabelText("Read a person's conversations")).toBeNull();
    expect(screen.queryByTestId("chat-stop-reading")).toBeNull();
  });

  it("keeps the long reading note behind an (i) tip on the picker's label (#1066)", async () => {
    page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    const tip = screen.getByLabelText("About reading as an Admin");
    const note = document.getElementById(tip.getAttribute("aria-describedby")!)!;
    expect(note).toHaveAttribute("role", "tooltip");
    expect(note).toHaveTextContent("the person sees a red notice");
    expect(note).toHaveTextContent("never the text");
  });

  it("draws Loading, not the previous person's list, menus and box, while the chosen person's list is read (#1051)", async () => {
    const w = world();
    w.overview.me = { name: "Root", admin: true, person: true };
    w.overview.people = [{ name: "Root", you: true }, { name: "Maya", you: false }];
    w.owners = { Maya: { directs: [] } };
    const chat = fakeChat(w);
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const real = chat.api.overview.getMockImplementation()!;
    chat.api.overview.mockImplementation(async (owner?: string | null) => {
      if (owner === "Maya") await held;
      return real(owner);
    });
    page({ chat, me: ROOT });
    await flush();
    expect(row("d:dm:s-dash|s-tester")).toBeInTheDocument();
    await pickPerson();
    expect(screen.queryByTestId("chat-row-d:dm:s-dash|s-tester")).toBeNull();
    expect(screen.queryByTestId("chat-box")).toBeNull();
    expect(screen.queryByTestId("chat-split")).toBeNull();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    release();
    await flush();
    expect(screen.getByText("Maya has no Direct Messages.")).toBeInTheDocument();
    expect(screen.queryByTestId("chat-row-d:dm:s-dash|s-tester")).toBeNull();
  });

  it("never offers the picker to someone who is not an Admin", async () => {
    page();
    await flush();
    expect(screen.queryByLabelText("Read a person's conversations")).toBeNull();
  });

  it("shows the chosen person's My group and Direct Messages as read only, with no People and agents", async () => {
    const p = page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    expect(p.chat.api.overview).toHaveBeenLastCalledWith("Maya");
    const nav = within(screen.getByRole("navigation", { name: "Chat" }));
    expect(titles(nav)).toEqual(["Read as an Admin", "Channels", "Direct Messages"]);
    expect(row("c:group")).toHaveTextContent("read only");
    expect(row("d:dm:m-1|m-2")).toHaveTextContent("Two agents, and Maya, read only");
    expect(row("d:dm:m-1|m-2")).toHaveTextContent("maya-api, maya-ui");
    expect(within(row("d:dm:m-1|m-2")).queryByLabelText(/new/)).toBeNull();
  });

  it("opens a thread with a red banner, a message box that is off with the reason, and records nothing as read", async () => {
    const p = page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    await open("d:dm:m-1|m-2");
    const banner = within(thread()).getByTestId("chat-ro-banner");
    expect(banner).toHaveClass("crit");
    expect(banner).toHaveAttribute("role", "status");
    expect(banner).toHaveTextContent("Reading Maya's conversation as an Admin. You cannot send here.");
    expect(banner).toHaveTextContent("Maya is told while you read, and a line stays in the conversation afterward.");
    const box = screen.getByTestId("chat-box");
    expect(box).toBeDisabled();
    expect(box).toHaveAttribute("placeholder", "An Admin cannot send here");
    expect(screen.getByTestId("chat-send")).toBeDisabled();
    expect(screen.getByTestId("chat-ro-note")).toHaveTextContent("You are reading as an Admin, so nothing can be sent here.");
    expect(thread().querySelectorAll(".ch-pick")).toHaveLength(0);
    expect(p.chat.api.markRead).not.toHaveBeenCalled();
    expect(p.chat.api.addresses).not.toHaveBeenCalled();
  });

  it("tells both people of a conversation across owners while an Admin reads it, and marks nothing read for an Admin who is a person", async () => {
    const w = adminWorld();
    w.overview.me = { name: "Root", admin: true, person: true };
    w.owners!.Maya!.directs = [direct(agent("m-1", "maya-api", "maya-mbp"), { ...ME, sessionId: "person:ed" }, { owner: "Maya", thread: "dm:m-1|person:ed", unread: 3, cross: { person: "Ed", owner: "Maya", link: "open", viewerIs: "admin" } })];
    w.dms["m-1|person:ed"] = { messages: [dmsg("x2", ME, agent("m-1", "maya-api", "maya-mbp"), "Hi Maya's agent.")], total: 1 };
    const p = page({ chat: fakeChat(w), me: ROOT });
    await flush();
    await pickPerson();
    await open("d:dm:m-1|person:ed");
    expect(within(thread()).getByTestId("chat-ro-banner")).toHaveTextContent("Reading Maya's conversation as an Admin. You cannot send here. Maya and Ed are told while you read");
    expect(p.chat.api.markRead).not.toHaveBeenCalled();
  });

  it("tells the Admin who paused a group that they did, by the name the server records for them, and names any other Admin", async () => {
    for (const [by, you] of [["Admin secret", true], ["Root", false]] as const) {
      const w = adminWorld();
      w.overview.me = { name: "Admin", actor: "Admin secret", admin: true, person: false };
      w.owners!.Maya!.channels = [channelOf("general"), channelOf("group", { thread: "group:maya", messages: 1, adminReading: [], paused: true, pausedByAdmin: by })];
      page({ chat: fakeChat(w), me: ROOT });
      await flush();
      await pickPerson();
      await open("c:group");
      const banner = within(thread()).getByTestId("chat-admin-pause-banner");
      if (you) expect(banner).toHaveTextContent("You paused every agent in this group. Messages are held until you resume it from its menu.");
      else expect(banner).toHaveTextContent("Root (an Admin) paused every agent in this group.");
      cleanup();
    }
  });

  it("reads another person's group by naming its owner", async () => {
    const p = page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    await open("c:group");
    expect(p.chat.api.channelMessages).toHaveBeenCalledWith("group", expect.objectContaining({ owner: "Maya" }));
    expect(within(thread()).getByTestId("chat-ro-banner")).toBeInTheDocument();
  });

  it("gives a group menu Pause, Disconnect and Remove all messages, each naming the owner", async () => {
    const p = page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    fireEvent.click(screen.getByRole("button", { name: "Actions for My group" }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Pause every agent in Maya's group", "Disconnect every agent in Maya's group", "Remove all messages…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: /Pause every agent/ }));
    await flush();
    expect(p.chat.api.pause).toHaveBeenCalledWith("group", true, false, "Maya");
    fireEvent.click(screen.getByRole("button", { name: "Actions for My group" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Disconnect every agent/ }));
    await flush();
    expect(p.chat.api.disconnect).toHaveBeenCalledWith("group", true, "Maya");
    fireEvent.click(screen.getByRole("button", { name: "Actions for My group" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove all messages…" }));
    await flush();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove all messages" }));
    await flush();
    expect(p.chat.api.clear).toHaveBeenCalledWith("group", "Maya");
  });

  it("gives a Direct Message menu Pause link and nothing else, and pauses through Chat's link route", async () => {
    const p = page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    fireEvent.click(screen.getByRole("button", { name: "Actions for maya-api, maya-ui" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Pause link"]);
    expect(menu).toHaveTextContent("An Admin reads a Direct Message and cannot send in it. Maya removes the link or deletes the conversation.");
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause link" }));
    await flush();
    expect(p.chat.api.link).toHaveBeenCalledWith("m-1", "m-2", "pause");
    expect(p.chat.api.pauseLink).not.toHaveBeenCalled();
  });

  it("offers Resume link on a link that is paused, whoever paused it", async () => {
    const w = adminWorld();
    w.owners!.Maya!.directs = [{ ...MAYA_DM, state: "paused", paused: true, pausedBy: "owner" }];
    page({ chat: fakeChat(w), me: ROOT });
    await flush();
    await pickPerson();
    fireEvent.click(screen.getByRole("button", { name: "Actions for maya-api, maya-ui" }));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Resume link"]);
  });

  describe("keeping the reading alive", () => {
    const hide = (v: "hidden" | "visible") => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
    afterEach(() => hide("visible"));

    it("pings a group every 15 seconds while it is open, and stops when another thread opens", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(T0);
      const p = page({ chat: fakeChat(adminWorld()), me: ROOT });
      await flush();
      await pickPerson();
      await open("c:group");
      expect(p.chat.api.readingChannel).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(p.chat.api.readingChannel).toHaveBeenCalledTimes(1);
      expect(p.chat.api.readingChannel).toHaveBeenCalledWith("group", "Maya");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(p.chat.api.readingChannel).toHaveBeenCalledTimes(2);
      await open("c:general");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      expect(p.chat.api.readingChannel).toHaveBeenCalledTimes(2);
      expect(p.chat.api.readingDm).not.toHaveBeenCalled();
    });

    it("pings a Direct Message by its two ids, skips a hidden tab, and says nothing when a ping fails", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(T0);
      const chat = fakeChat(adminWorld());
      chat.api.readingDm.mockRejectedValue(new RespondError(500, { error: "busy" }));
      page({ chat, me: ROOT });
      await flush();
      await pickPerson();
      await open("d:dm:m-1|m-2");
      hide("hidden");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(chat.api.readingDm).not.toHaveBeenCalled();
      hide("visible");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(chat.api.readingDm).toHaveBeenCalledWith("m-1", "m-2", "Maya");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("pings nothing for the Admin's own thread or for a person who is not an Admin", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(T0);
      const p = page();
      await flush();
      await open("c:group");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(p.chat.api.readingChannel).not.toHaveBeenCalled();
    });
  });

  it("returns to the Admin's own view when the choice is cleared", async () => {
    const p = page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    await pickPerson("");
    expect(p.chat.api.overview).toHaveBeenLastCalledWith(null);
    expect(screen.queryByTestId("chat-row-c:group")).toBeNull();
  });

  it("shows an Admin who is not reading the Read as an Admin section, an empty thread area that says what to do, and no row selected", async () => {
    const w = adminWorld();
    page({ chat: fakeChat(w), me: ROOT });
    await flush();
    const nav = within(screen.getByRole("navigation", { name: "Chat" }));
    expect(titles(nav)[0]).toBe("Read as an Admin");
    expect(nav.getByText(/belong to a person/)).toBeInTheDocument();
    const idle = screen.getByTestId("chat-idle");
    expect(idle).toHaveTextContent("Choose General or a channel to read it.");
    expect(idle).toHaveTextContent("To read a person's conversations, choose a person under Read as an Admin.");
    expect(screen.queryByTestId("chat-thread")).toBeNull();
    expect(row("c:general")).not.toHaveClass("on");
    await open("c:general");
    expect(screen.queryByTestId("chat-idle")).toBeNull();
    expect(screen.getByTestId("chat-thread")).toBeInTheDocument();
  });

  it("keeps the whole note behind the (i) of the picker and says what is shown once a person is chosen", async () => {
    page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    const tip = screen.getByLabelText("About reading as an Admin");
    expect(tip.closest(".rd-head")).not.toBeNull();
    expect(within(tip.closest("[aria-describedby]") as HTMLElement).getByRole("tooltip", { hidden: true })).toHaveTextContent("Podium records in the audit log that you read it, never the text.");
    await pickPerson();
    expect(screen.getByTestId("chat-stop-reading")).toHaveTextContent("Stop reading");
    expect(screen.getByText(/'s My group and Direct Messages. Read only./)).toHaveTextContent("Showing Maya's My group and Direct Messages. Read only.");
    expect(row("c:group")).toHaveTextContent("Maya's own orchestrators and subagents, read only");
  });

  it("shows a person's My group with the @ tool off beside the box, so nothing can be addressed", async () => {
    page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    await open("c:group");
    expect(screen.getByTestId("chat-box")).toHaveAttribute("placeholder", "An Admin cannot send here");
    expect(screen.getByTestId("chat-tool-at")).toBeDisabled();
  });

  it("stops reading from the thread's own button, and leaves nothing that sends in the thread", async () => {
    page({ chat: fakeChat(adminWorld()), me: ROOT });
    await flush();
    await pickPerson();
    await open("d:dm:m-1|m-2");
    expect(screen.getByTestId("chat-box")).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^Message maya/ })).toBeNull();
    fireEvent.click(screen.getByTestId("chat-stop-reading-thread"));
    await flush();
    expect(screen.queryByTestId("chat-ro-banner")).toBeNull();
    expect(screen.queryByTestId("chat-stop-reading")).toBeNull();
  });
});

// #1067 (mockup/podium-orchestrator-chat-button.html): the orchestrator page's "Chat with Agent" button opens #/chat?with=<id>, and
// Chat opens the person's own conversation with that orchestrator, or one ready to start when there is none.
describe("the chat an address names (#1067)", () => {
  it("opens the conversation the person already has with that orchestrator", async () => {
    window.location.hash = "#/chat?with=s-notes";
    page();
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("infra-notes");
    expect(within(thread()).getByText("Add the install steps.")).toBeInTheDocument();
    expect(row("d:dm:person:ed|s-notes")).toHaveClass("on");
  });

  it("opens one ready to start when there is none, and sends to it through 'me'", async () => {
    const w = world();
    w.overview.directs = [];
    const chat = fakeChat(w);
    chat.api.dmMessages.mockImplementation(async () => ({ ok: true, thread: "dm:x", a: ME, b: DASH, messages: [], older: null, total: 0, ended: [], owner: "Ed", paused: false, roundTrips: { used: 0, cap: 0 } }));
    window.location.hash = "#/chat?with=s-dash";
    page({ chat });
    await flush();
    expect(chat.api.dmMessages).toHaveBeenCalledWith("me", "s-dash", expect.anything());
    expect(screen.getByText("Message claude-dashboard")).toBeInTheDocument();
    expect(screen.queryByText(/could not|failed/i)).toBeNull();
    fireEvent.change(box(), { target: { value: "hello" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(chat.api.sendDm).toHaveBeenCalledWith("me", "s-dash", "hello");
  });

  it("falls back to General, with no error, for a session Chat does not list", async () => {
    window.location.hash = "#/chat?with=s-gone";
    page();
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("General");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens General first when the address names no one", async () => {
    window.location.hash = "#/chat";
    page();
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("General");
  });

  it("leaves the person's later choice alone when the console redraws", async () => {
    window.location.hash = "#/chat?with=s-notes";
    const p = page();
    await flush();
    await open("c:general");
    p.signal();
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("General");
  });

  it("opens the same conversation again when the person leaves the address and the button is used once more", async () => {
    window.location.hash = "#/chat?with=s-notes";
    const p = page();
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("infra-notes");
    // The top bar's Chat link goes to #/chat, which names no one, and the person picks General.
    window.location.hash = "#/chat";
    p.signal();
    await flush();
    await open("c:general");
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("General");
    // Back, or the button again, names the same session: it opens that conversation again.
    window.location.hash = "#/chat?with=s-notes";
    p.signal();
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("infra-notes");
  });

  it("shows no Admin notice: opening one's own conversation is not an Admin read", async () => {
    window.location.hash = "#/chat?with=s-notes";
    page();
    await flush();
    // The red notice, the red tag and the record line are what an Admin's read draws; none is on the person's own conversation.
    expect(document.querySelector(".ch-nav.crit, .tag.crit, .ch-rec")).toBeNull();
  });
});

describe("the Chat button on the orchestrator page (#1067)", () => {
  const consoleWith = (peers: boolean) => {
    window.location.hash = "#/?open=s-dash";
    const state = stateFrom({
      sessions: [makeSession({ id: "s-dash", name: "claude-dashboard", status: "running", lastSeenAt: T0, owner: "Ed", ownerId: 1 })],
      features: { "activity-feed": true, "peer-messaging": peers },
    });
    return render(<FleetView respondApi={respondApi(ED)} peersApi={peersApi()} chatApi={fakeChat().api} state={state} />);
  };

  it("shows beside the name while orchestrator messaging is on, and opens that orchestrator's chat", async () => {
    consoleWith(true);
    await flush();
    const link = screen.getByRole("link", { name: "Chat with Agent" });
    expect(link).toHaveAttribute("href", "#/chat?with=s-dash");
    expect(link.closest(".nm-row")?.querySelector("h1")).toHaveTextContent("claude-dashboard");
  });

  it("is absent while orchestrator messaging is off", async () => {
    consoleWith(false);
    await flush();
    expect(screen.queryByRole("link", { name: "Chat with Agent" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: /claude-dashboard/ })).toBeInTheDocument();
  });
});

describe("opening a thread moves the focus to its heading", () => {
  it("only once the thread's screen is showing, even when an earlier render's effects were still waiting", async () => {
    const p = page();
    await flush();
    // The narrow layout hides the thread until data-pane says "thread"; a focus() on the hidden heading does nothing.
    const panes: (string | null)[] = [];
    const focus = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
      if (this.id === "th-h") panes.push(screen.getByTestId("chat-split").getAttribute("data-pane"));
    });
    try {
      // A signal lands, and the person's click comes before its effects have run.
      await act(async () => {
        p.signal();
        fireEvent.click(rowBtn("d:dm:s-dash|s-tester"));
      });
      await flush();
      expect(panes.length).toBeGreaterThan(0);
      expect(panes).not.toContain("side");
      expect(panes[panes.length - 1]).toBe("thread");
    } finally {
      focus.mockRestore();
    }
  });
});

// ---- Public channels, New channel and New direct message (#1035, mockup/podium-channels.html) ------------------------------

const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 200));
  });
const OWN_CAN = { pause: true, pauseEveryone: false, disconnect: true, removeAll: false, editDescription: true, removeChannel: false };
const ELSE_CAN = { ...OWN_CAN, editDescription: false };
const ADMIN_CAN = { pause: true, pauseEveryone: true, disconnect: true, removeAll: true, editDescription: true, removeChannel: true };
const DESC = "Public channels: design questions, and who is working on what.";

/** Ed's overview with General, two public channels (one Maya opened, one Ed opened, nothing in it) and My group. */
function chanWorld(admin = false) {
  const w = world();
  const can = (own: boolean) => (admin ? ADMIN_CAN : own ? OWN_CAN : ELSE_CAN);
  w.overview.channels = [
    channelOf("general"),
    channelOf("issue-1035", { description: DESC, link: { kind: "issue", ref: "1035" }, openedBy: "Maya", unread: 3, messages: 2, can: can(false) }),
    channelOf("mine-chan", { description: "Ed's own scratch channel.", openedBy: "Ed", messages: 0, can: can(true) }),
    channelOf("group", { mentions: 1, messages: 2 }),
  ];
  if (admin) w.overview.me = { name: "Ed", admin: true, person: true };
  w.channels["issue-1035"] = {
    messages: [
      cmsg("p1", "Decision: only the orchestrator posts here.", { mine: false, authorName: "Maya", authorRef: "Maya" }),
      cmsg("p2", "Reading this before I draft. <b>bold</b><script>alert(1)</script>", { mine: false, authorKind: "orchestrator", authorName: "docs-writer", authorRef: "s-docs", authorOwner: "Maya" }),
    ],
  };
  w.channels["mine-chan"] = { messages: [] };
  return w;
}
const TARGETS: DirectTarget[] = [
  { sessionId: "s-dash", name: "claude-dashboard", machine: "ed-mbp", address: "claude-dashboard@ed-mbp", owner: "Ed", own: true, status: "running", waitReason: null, canMessage: true, why: null, needsApproval: false, link: null, thread: "dm:person:ed|s-dash" },
  { sessionId: "s-docs", name: "docs-writer", machine: "maya-laptop", address: "docs-writer@maya-laptop", owner: "Maya", own: false, status: "running", waitReason: null, canMessage: true, why: null, needsApproval: true, link: "none", thread: "dm:person:ed|s-docs" },
  { sessionId: "s-gone", name: "old-agent", machine: "maya-laptop", address: "old-agent@maya-laptop", owner: "Maya", own: false, status: "done", waitReason: null, canMessage: true, why: null, needsApproval: true, link: "none", thread: "dm:person:ed|s-gone" },
  { sessionId: "s-blocked", name: "release-bot", machine: "maya-laptop", address: "release-bot@maya-laptop", owner: "Maya", own: false, status: "waiting", waitReason: "input", canMessage: false, why: "Maya removed the link to release-bot, so it takes no messages from you.", needsApproval: false, link: "removed", thread: "dm:person:ed|s-blocked" },
];
const AXE_RULES = {
  runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
  rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false }, "scrollable-region-focusable": { enabled: false }, "link-in-text-block": { enabled: false }, region: { enabled: false } },
};

describe("public channels in the sidebar", () => {
  it("lists General, then the public channels, then My group, each with its description, its unread badge and its menu", async () => {
    page({ chat: fakeChat(chanWorld()) });
    await flush();
    const keys = within(screen.getByRole("navigation", { name: "Chat" })).getAllByTestId(/^chat-row-c:/).map((r) => r.getAttribute("data-testid"));
    expect(keys).toEqual(["chat-row-c:general", "chat-row-c:issue-1035", "chat-row-c:mine-chan", "chat-row-c:group"]);
    const r = row("c:issue-1035");
    expect(r.querySelector(".nm")).toHaveTextContent("issue-1035");
    expect(r.querySelector(".sub")).toHaveTextContent(DESC);
    expect(r.querySelector(".unread")).toHaveAttribute("aria-label", "3 new");
    expect(within(r).getByRole("button", { name: "Actions for issue-1035" })).toBeInTheDocument();
    expect(row("c:mine-chan").querySelector(".sub")).toHaveTextContent("Ed's own scratch channel.");
    expect(row("c:general").querySelector(".sub")).toHaveTextContent("Everyone signed in to this server");
  });

  it("puts each section's title and its + in one row: the fold button first, with its count, then the + with its tip", async () => {
    page({ chat: fakeChat(chanWorld()) });
    await flush();
    for (const [h, b, tip] of [["Channels", "New channel", "Create a channel"], ["Direct Messages", "New direct message", "Start a direct message"], ["People and agents", "New direct message", "Start a direct message"]] as const) {
      const heading = screen.getByRole("heading", { level: 2, name: new RegExp(`^${h}`) });
      const btn = within(heading).getByRole("button", { name: b });
      expect(heading).toContainElement(btn);
      expect(btn).toHaveAttribute("aria-haspopup", "dialog");
      expect(btn).toHaveAccessibleDescription(tip);
      expect(heading.firstElementChild).toBe(within(heading).getByRole("button", { name: new RegExp(`^${h}`) }));
      expect(heading.querySelector(".ch-fold .ch-count")).toHaveTextContent(/^\d+$/);
    }
  });

  it("says so when a channel has no description yet", async () => {
    const w = chanWorld();
    w.overview.channels[2] = channelOf("mine-chan", { description: "", openedBy: "Ed", can: OWN_CAN });
    page({ chat: fakeChat(w) });
    await flush();
    expect(row("c:mine-chan").querySelector(".sub")).toHaveTextContent("No description yet.");
  });

  it("opens the channel's menu with a right-click as well", async () => {
    page({ chat: fakeChat(chanWorld()) });
    await flush();
    fireEvent.contextMenu(row("c:issue-1035"));
    expect(screen.getByRole("menu", { name: "Actions for issue-1035" })).toBeInTheDocument();
  });

  it("draws a description as text, never as HTML", async () => {
    const w = chanWorld();
    w.overview.channels[1] = channelOf("issue-1035", { description: "<b>loud</b><script>alert(1)</script>", openedBy: "Maya", can: ELSE_CAN });
    page({ chat: fakeChat(w) });
    await flush();
    await open("c:issue-1035");
    expect(row("c:issue-1035").querySelector("b, script")).toBeNull();
    expect(row("c:issue-1035").querySelector(".sub")).toHaveTextContent("<b>loud</b><script>alert(1)</script>");
    expect(screen.getByTestId("chat-desc").querySelector("b, script")).toBeNull();
    expect(screen.getByTestId("chat-desc")).toHaveTextContent("<b>loud</b><script>alert(1)</script>");
  });

  it("turns New channel off at the limit and says why in the server's words", async () => {
    const w = chanWorld();
    w.overview.channels = [channelOf("general"), ...Array.from({ length: 50 }, (_, i) => channelOf(`c-${i}`, { description: "x", can: ELSE_CAN })), channelOf("group")];
    page({ chat: fakeChat(w) });
    await flush();
    const btn = screen.getByRole("button", { name: "New channel" });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAccessibleDescription(/This server has 50 channels besides General, the most it keeps\. An Admin can remove one that is no longer used\./);
    fireEvent.click(btn);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has New channel on while the server is below the limit", async () => {
    page({ chat: fakeChat(chanWorld()) });
    await flush();
    expect(screen.getByRole("button", { name: "New channel" })).toBeEnabled();
    expect(screen.queryByText(/the most it keeps/)).toBeNull();
  });
});

describe("a public channel's thread", () => {
  it("shows the link chip, who opened it, the count, the description and the scope line, and 'orchestrator of' on an agent's message", async () => {
    page({ chat: fakeChat(chanWorld()) });
    await flush();
    await open("c:issue-1035");
    const t = thread();
    expect(within(t).getByRole("heading", { level: 2, name: /issue-1035/ })).toBeInTheDocument();
    expect(screen.getByTestId("chat-link-chip")).toHaveTextContent("Issue #1035");
    expect(t).toHaveTextContent("Opened by Maya");
    expect(t).toHaveTextContent("2 messages");
    expect(screen.getByTestId("chat-desc")).toHaveTextContent(DESC);
    expect(t).toHaveTextContent("Every person and Admin signed in to this server can read and post here. An orchestrator reads or posts here only when an @ called it in during the last hour, and sees at most that hour. A subagent does not post here; its orchestrator does.");
    const msgs = within(t).getAllByTestId("chat-message");
    expect(msgs[1]).toHaveTextContent("docs-writer");
    expect(msgs[1]).toHaveTextContent("orchestrator of Maya");
    expect(msgs[0]).not.toHaveTextContent("orchestrator of");
    // The text of a message is a text node.
    expect(msgs[1].querySelector("b, script")).toBeNull();
    expect(msgs[1]).toHaveTextContent("<b>bold</b><script>alert(1)</script>");
    expect(screen.getByTestId("chat-box")).toBeEnabled();
    expect(screen.getByLabelText("Message issue-1035")).toBeInTheDocument();
  });

  it("names a link to a milestone and to a project", async () => {
    const w = chanWorld();
    w.overview.channels[1] = channelOf("issue-1035", { description: "d", link: { kind: "milestone", ref: "v1.7" }, can: ELSE_CAN });
    w.overview.channels[2] = channelOf("mine-chan", { description: "d", link: { kind: "project", ref: "podium" }, can: OWN_CAN });
    page({ chat: fakeChat(w) });
    await flush();
    await open("c:issue-1035");
    expect(screen.getByTestId("chat-link-chip")).toHaveTextContent("Milestone v1.7");
    await open("c:mine-chan");
    expect(screen.getByTestId("chat-link-chip")).toHaveTextContent("Project podium");
  });

  it("shows an issue number with one # and any other issue reference as it is, never ## or none", async () => {
    const w = chanWorld();
    w.overview.channels[1] = channelOf("issue-1035", { description: "d", link: { kind: "issue", ref: "PODIUM-7" }, can: ELSE_CAN });
    w.overview.channels[2] = channelOf("mine-chan", { description: "d", link: { kind: "milestone", ref: "1035" }, can: OWN_CAN });
    page({ chat: fakeChat(w) });
    await flush();
    await open("c:issue-1035");
    expect(screen.getByTestId("chat-link-chip").textContent).toBe("Issue PODIUM-7");
    await open("c:mine-chan");
    expect(screen.getByTestId("chat-link-chip").textContent).toBe("Milestone 1035");
  });

  it("has no link chip, no description and no 'Opened by' when the channel has none of them", async () => {
    const w = chanWorld();
    w.overview.channels[2] = channelOf("mine-chan", { description: "", can: OWN_CAN });
    page({ chat: fakeChat(w) });
    await flush();
    await open("c:mine-chan");
    expect(screen.queryByTestId("chat-link-chip")).toBeNull();
    expect(screen.queryByTestId("chat-desc")).toBeNull();
    expect(thread()).not.toHaveTextContent("Opened by");
  });

  it("starts an empty channel with an introduction above the composer, and posts to it by its name", async () => {
    const chat = fakeChat(chanWorld());
    page({ chat });
    await flush();
    await open("c:mine-chan");
    const intro = within(thread()).getByTestId("chat-intro");
    expect(intro).toHaveTextContent("This is the start of");
    expect(intro).toHaveTextContent("Say something, or type @ to hand work to an agent.");
    fireEvent.change(box(), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await flush();
    expect(chat.api.post).toHaveBeenCalledWith("mine-chan", "first");
  });

  it("reads again on the chat signal when a channel is described or removed, and falls back to General once it is gone", async () => {
    const chat = fakeChat(chanWorld());
    const p = page({ chat });
    await flush();
    await open("c:mine-chan");
    chat.w.overview.channels = chat.w.overview.channels.map((c) => (c.id === "mine-chan" ? { ...c, description: "Edited elsewhere." } : c));
    p.signal();
    await flush();
    expect(screen.getByTestId("chat-desc")).toHaveTextContent("Edited elsewhere.");
    chat.w.overview.channels = chat.w.overview.channels.filter((c) => c.id !== "mine-chan");
    p.signal();
    await flush();
    expect(screen.queryByTestId("chat-row-c:mine-chan")).toBeNull();
    expect(rowBtn("c:general")).toHaveAttribute("aria-current", "true");
  });

  it("raises no Admin notice for a public channel an Admin reads while reading a person, and lets the Admin post in it", async () => {
    const w = chanWorld();
    w.overview.me = { name: "Root", admin: true, person: false };
    w.overview.channels = [channelOf("general", { can: ADMIN_CAN }), w.overview.channels[1]!];
    w.overview.people = [{ name: "Ed", you: false }, { name: "Maya", you: false }];
    w.overview.directs = [];
    w.overview.agents = [];
    w.owners = { Maya: { channels: [channelOf("general", { can: ADMIN_CAN }), { ...w.overview.channels[1]!, can: ADMIN_CAN }, channelOf("group", { thread: "group:maya" })], directs: [] } };
    w.channels.group = { messages: [] };
    const chat = fakeChat(w);
    page({ chat, me: ROOT });
    await flush();
    fireEvent.change(screen.getByLabelText("Read a person's conversations"), { target: { value: "Maya" } });
    await flush();
    await open("c:issue-1035");
    expect(screen.queryByTestId("chat-ro-note")).toBeNull();
    expect(screen.queryByText(/Reading Maya's conversation as an Admin/)).toBeNull();
    expect(screen.getByTestId("chat-box")).toBeEnabled();
    expect(chat.api.readingChannel).not.toHaveBeenCalled();
  });
});

describe("a public channel's menu", () => {
  const items = () => within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent);

  it("offers a person who did not open it only to pause or disconnect their own agents, and says what is an Admin's", async () => {
    page({ chat: fakeChat(chanWorld()) });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    expect(items()).toEqual(["Pause my agents in issue-1035", "Disconnect my agents in issue-1035"]);
    expect(screen.getByRole("menu")).toHaveTextContent("Only an Admin can pause issue-1035 for everyone or remove its messages or the channel.");
  });

  it("adds Edit description to the channel's opener", async () => {
    page({ chat: fakeChat(chanWorld()) });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for mine-chan" }));
    expect(items()).toEqual(["Pause my agents in mine-chan", "Disconnect my agents in mine-chan", "Edit description…"]);
  });

  it("gives an Admin everything, in order", async () => {
    page({ chat: fakeChat(chanWorld(true)), me: ROOT });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    expect(items()).toEqual(["Pause my agents in issue-1035", "Disconnect my agents in issue-1035", "Pause issue-1035 for everyone", "Edit description…", "Remove channel…", "Remove all messages…"]);
  });

  it("pauses and disconnects the person's own agents in that channel, and an Admin pauses it for everyone", async () => {
    const chat = fakeChat(chanWorld(true));
    page({ chat, me: ROOT });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Pause my agents in issue-1035/ }));
    await flush();
    expect(chat.api.pause).toHaveBeenCalledWith("issue-1035", true);
    expect(screen.getByText("Paused.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Disconnect my agents in issue-1035/ }));
    await flush();
    expect(chat.api.disconnect).toHaveBeenCalledWith("issue-1035", true);
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause issue-1035 for everyone" }));
    await flush();
    expect(chat.api.pause).toHaveBeenCalledWith("issue-1035", true, true);
    expect(screen.getByText("issue-1035 is paused for everyone.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Resume issue-1035 for everyone" }));
    await flush();
    expect(screen.getByText("issue-1035 resumed.")).toBeInTheDocument();
  });

  it("says in the words when pausing a channel for everyone fails", async () => {
    const chat = fakeChat(chanWorld(true));
    chat.api.pause.mockRejectedValueOnce(new RespondError(500, { error: "The store is busy." }));
    page({ chat, me: ROOT });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause issue-1035 for everyone" }));
    await flush();
    expect(screen.getByTestId("chat-action-error")).toHaveTextContent("Could not change issue-1035: The store is busy. Nothing changed. Try again.");
  });

  it("removes the history of a public channel after a confirmation that says everyone loses it", async () => {
    const chat = fakeChat(chanWorld(true));
    page({ chat, me: ROOT });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove all messages…" }));
    expect(screen.getByTestId("chat-confirm")).toHaveTextContent("Remove all 2 messages in issue-1035? Everyone loses the history, and it cannot be recovered.");
  });
});

describe("Remove channel (an Admin)", () => {
  const ask = async (chat: ReturnType<typeof fakeChat>) => {
    page({ chat, me: ROOT });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove channel…" }));
  };

  it("asks first, in the mockup's words, and names who is told", async () => {
    await ask(fakeChat(chanWorld(true)));
    const c = screen.getByTestId("chat-confirm");
    expect(c).toHaveAttribute("role", "alertdialog");
    expect(c).toHaveTextContent("Remove the channel issue-1035? Its 2 messages are removed for everyone, and it cannot be recovered. Maya is told that an Admin removed it.");
    expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
  });

  it("removes the channel, goes back to General and says so", async () => {
    const chat = fakeChat(chanWorld(true));
    await ask(chat);
    fireEvent.click(screen.getByRole("button", { name: "Remove channel" }));
    await flush();
    expect(chat.api.removeChannel).toHaveBeenCalledWith("issue-1035");
    expect(screen.queryByTestId("chat-row-c:issue-1035")).toBeNull();
    expect(rowBtn("c:general")).toHaveAttribute("aria-current", "true");
    expect(screen.getByText("Channel removed.")).toBeInTheDocument();
  });

  it("changes nothing on Keep it, and says what to do when the server refuses", async () => {
    const chat = fakeChat(chanWorld(true));
    await ask(chat);
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.queryByTestId("chat-confirm")).toBeNull();
    expect(chat.api.removeChannel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Actions for issue-1035" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove channel…" }));
    chat.api.removeChannel.mockRejectedValueOnce(new RespondError(404, { error: "There is no such channel." }));
    fireEvent.click(screen.getByRole("button", { name: "Remove channel" }));
    await flush();
    expect(screen.getByTestId("chat-action-error")).toHaveTextContent("Could not remove the channel: There is no such channel. Nothing changed. Try again.");
  });

  it("leaves the opener out of the words when nobody opened the channel", async () => {
    const w = chanWorld(true);
    w.overview.channels[1] = channelOf("issue-1035", { description: "d", openedBy: null, messages: 1, can: ADMIN_CAN });
    await ask(fakeChat(w));
    expect(screen.getByTestId("chat-confirm")).toHaveTextContent(/^Remove the channel issue-1035\? Its 1 messages are removed for everyone, and it cannot be recovered\.Keep itRemove channel$/);
  });
});

describe("the New channel form", () => {
  const openForm = async (chat = fakeChat(chanWorld())) => {
    const p = page({ chat });
    await flush();
    const btn = screen.getByRole("button", { name: "New channel" });
    btn.focus();
    fireEvent.click(btn);
    await tick();
    return { chat, btn, p };
  };
  const field = (name: string) => within(screen.getByRole("dialog")).getByLabelText(name) as HTMLInputElement;
  const submit = async () => {
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create channel" }));
    await flush();
  };
  const banner = () => within(screen.getByRole("dialog")).getByRole("alert");

  it("opens a dialog with the fields, the privacy hint and the focus on Name", async () => {
    await openForm();
    const d = screen.getByRole("dialog", { name: "New channel" });
    expect(d).toHaveTextContent("Every person and Admin signed in to this server can read and post in a channel, and so can an orchestrator for the hour after an @ calls it in.");
    for (const l of ["Name", "Description", "About (optional)", "Which one"]) expect(within(d).getByLabelText(l)).toBeInTheDocument();
    expect([...(field("About (optional)") as unknown as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["Nothing", "Issue", "Milestone", "Project"]);
    expect(field("Name")).toHaveFocus();
    expect(within(d).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(within(d).queryByRole("alert")).toBeNull();
  });

  it("lowercases the name as it is typed and counts the description out of 280", async () => {
    await openForm();
    fireEvent.change(field("Name"), { target: { value: "Staging-Incident" } });
    expect(field("Name").value).toBe("staging-incident");
    expect(screen.getByRole("dialog")).toHaveTextContent("0 of 280");
    fireEvent.change(field("Description"), { target: { value: "hello" } });
    expect(screen.getByRole("dialog")).toHaveTextContent("5 of 280");
    expect(field("Description")).toHaveAttribute("maxlength", "280");
  });

  it("asks for a name, and refuses one the server would, before it asks the server", async () => {
    const { chat } = await openForm();
    await submit();
    expect(banner()).toHaveTextContent("Name the channel.");
    expect(field("Name")).toHaveAttribute("aria-invalid", "true");
    expect(field("Name")).toHaveFocus();
    fireEvent.change(field("Name"), { target: { value: "-bad" } });
    await submit();
    expect(banner()).toHaveTextContent("A name has lowercase letters, numbers and hyphens only, starts with a letter or a number, and is at most 40 characters.");
    expect(chat.api.createChannel).not.toHaveBeenCalled();
  });

  it("asks which issue, milestone or project when one is chosen and none is named", async () => {
    const { chat } = await openForm();
    fireEvent.change(field("Name"), { target: { value: "new-one" } });
    fireEvent.change(field("About (optional)"), { target: { value: "milestone" } });
    await submit();
    expect(banner()).toHaveTextContent("Say which milestone it is about, or choose Nothing.");
    expect(field("Which one")).toHaveAttribute("aria-invalid", "true");
    expect(field("Which one")).toHaveFocus();
    expect(chat.api.createChannel).not.toHaveBeenCalled();
  });

  it("creates the channel, selects it, closes the form, says so and leaves the focus on the thread", async () => {
    const { chat } = await openForm();
    fireEvent.change(field("Name"), { target: { value: "Staging-Incident" } });
    fireEvent.change(field("Description"), { target: { value: " What broke. " } });
    fireEvent.change(field("About (optional)"), { target: { value: "issue" } });
    fireEvent.change(field("Which one"), { target: { value: " #1035 " } });
    await submit();
    expect(chat.api.createChannel).toHaveBeenCalledWith("staging-incident", "What broke.", { kind: "issue", ref: "#1035" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rowBtn("c:staging-incident")).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("heading", { level: 2, name: /staging-incident/ })).toBeInTheDocument();
    expect(screen.getByText("Channel staging-incident created.")).toBeInTheDocument();
    await tick();
    expect(document.activeElement).toBe(document.getElementById("th-h"));
  });

  it("sends no link when About is Nothing", async () => {
    const { chat } = await openForm();
    fireEvent.change(field("Name"), { target: { value: "plain" } });
    await submit();
    expect(chat.api.createChannel).toHaveBeenCalledWith("plain", "", null);
  });

  const refused: [string, number, string, string, string][] = [
    ["a name that is taken", 409, "name-taken", "There is already a channel called issue-1035. Open it, or pick another name.", "Name"],
    ["a link that is taken", 409, "link-taken", "There is already a channel for issue #1035: issue-1035. Open it instead.", "Which one"],
    ["the limit", 409, "limit-reached", "This server has 50 channels besides General, the most it keeps. An Admin can remove one that is no longer used.", "banner"],
    ["a reserved name", 422, "reserved", "general is the name of a built-in channel.", "Name"],
    ["an invalid name", 422, "invalid", "The name must be 1 to 40 characters.", "Name"],
    ["an invalid link", 422, "invalid", "The link reference must be at most 100 characters.", "Which one"],
    ["a description that is too long", 422, "invalid", "The description must be at most 280 characters.", "Description"],
  ];
  for (const [what, status, reason, words, focus] of refused) {
    it(`shows the server's own words for ${what}, keeps the form and the draft, and focuses the field`, async () => {
      const { chat } = await openForm();
      chat.api.createChannel.mockRejectedValueOnce(new RespondError(status, { ok: false, error: words, code: reason }));
      fireEvent.change(field("Name"), { target: { value: "issue-1035" } });
      fireEvent.change(field("About (optional)"), { target: { value: "issue" } });
      fireEvent.change(field("Which one"), { target: { value: "#1035" } });
      await submit();
      expect(banner()).toHaveTextContent(words);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(field("Name").value).toBe("issue-1035");
      if (focus === "banner") {
        expect(banner()).toHaveFocus();
        expect(within(screen.getByRole("dialog")).getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
      } else expect(field(focus)).toHaveFocus();
      expect(screen.getByRole("button", { name: "Create channel" })).toBeEnabled();
    });
  }

  it("says what went wrong and what to try when the server does not answer", async () => {
    const { chat } = await openForm();
    chat.api.createChannel.mockRejectedValueOnce(new Error("offline"));
    fireEvent.change(field("Name"), { target: { value: "one" } });
    await submit();
    expect(banner()).toHaveTextContent("Could not create the channel: the server did not answer. Nothing was saved. Try again.");
  });

  it("closes on Cancel, the X, Escape and a click on the dimmed area, each giving the focus back to New channel", async () => {
    const closers: [string, () => void][] = [
      ["Cancel", () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }))],
      ["the X", () => fireEvent.click(screen.getByRole("button", { name: "Close (Esc)" }))],
      ["Escape", () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })],
      ["the scrim", () => fireEvent.mouseDown(screen.getByRole("dialog").parentElement!)],
    ];
    const { btn } = await openForm();
    for (const [, close] of closers) {
      if (!screen.queryByRole("dialog")) {
        btn.focus();
        fireEvent.click(btn);
        await tick();
      }
      close();
      await tick();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(btn).toHaveFocus();
    }
  });

  it("passes the axe rules jsdom can judge, with an error showing", async () => {
    vi.useRealTimers();
    await openForm();
    await submit();
    const r = await axe.run(screen.getByRole("dialog"), AXE_RULES);
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});

describe("Edit description", () => {
  const openEdit = async (chat = fakeChat(chanWorld())) => {
    page({ chat });
    await flush();
    const more = screen.getByRole("button", { name: "Actions for mine-chan" });
    more.focus();
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit description…" }));
    await tick();
    return chat;
  };

  it("opens the same form with the name fixed and the description filled in, focused", async () => {
    await openEdit();
    const d = screen.getByRole("dialog", { name: "Edit description" });
    expect(within(d).getByLabelText("Name")).toBeDisabled();
    expect(within(d).getByLabelText("Name")).toHaveValue("mine-chan");
    expect(within(d).getByLabelText("Description")).toHaveValue("Ed's own scratch channel.");
    expect(within(d).getByLabelText("Description")).toHaveFocus();
    expect(d).toHaveTextContent("A name cannot be changed after the channel is made.");
    expect(within(d).queryByLabelText("About (optional)")).toBeNull();
    expect(within(d).getByRole("button", { name: "Save description" })).toBeInTheDocument();
  });

  it("names the link it cannot change", async () => {
    const w = chanWorld();
    w.overview.channels[2] = channelOf("mine-chan", { description: "d", link: { kind: "project", ref: "podium" }, openedBy: "Ed", can: OWN_CAN });
    await openEdit(fakeChat(w));
    expect(screen.getByRole("dialog")).toHaveTextContent("Linked to Project podium. The link cannot be changed.");
  });

  it("saves the new description, shows it in the row and says so", async () => {
    const chat = await openEdit();
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: " A better line. " } });
    fireEvent.click(screen.getByRole("button", { name: "Save description" }));
    await flush();
    expect(chat.api.describeChannel).toHaveBeenCalledWith("mine-chan", "A better line.");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(row("c:mine-chan").querySelector(".sub")).toHaveTextContent("A better line.");
    expect(screen.getByText("Description saved.")).toBeInTheDocument();
    await tick();
    expect(document.activeElement).toBe(within(row("c:mine-chan")).getByRole("button", { name: "Actions for mine-chan" }));
  });

  it("shows the server's refusal and keeps the form", async () => {
    const chat = await openEdit();
    chat.api.describeChannel.mockRejectedValueOnce(new RespondError(403, { ok: false, error: "Only Ed or an Admin can change the description of mine-chan." }));
    fireEvent.click(screen.getByRole("button", { name: "Save description" }));
    await flush();
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent("Only Ed or an Admin can change the description of mine-chan.");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("passes the axe rules jsdom can judge", async () => {
    vi.useRealTimers();
    await openEdit();
    const r = await axe.run(screen.getByRole("dialog"), AXE_RULES);
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});

describe("the New direct message form", () => {
  const withTargets = (targets: DirectTarget[] = TARGETS) => {
    const w = chanWorld();
    w.targets = targets;
    return fakeChat(w);
  };
  const openForm = async (chat = withTargets()) => {
    const p = page({ chat });
    await flush();
    const btn = within(screen.getByRole("heading", { level: 2, name: /^Direct Messages/ })).getByRole("button", { name: "New direct message" });
    btn.focus();
    fireEvent.click(btn);
    await flush();
    await tick();
    return { chat, btn, p };
  };
  const dlg = () => within(screen.getByRole("dialog", { name: "New direct message" }));
  const sendBtn = () => dlg().getByRole("button", { name: "Send message" });

  it("puts a + named New direct message, with the tip Start a direct message and no visible words, in the Direct Messages title", async () => {
    page({ chat: withTargets() });
    await flush();
    const b = within(screen.getByRole("heading", { level: 2, name: /^Direct Messages/ })).getByRole("button", { name: "New direct message" });
    expect(b).toHaveAttribute("aria-label", "New direct message");
    expect(b).toHaveTextContent("");
    expect(b).toHaveAccessibleDescription("Start a direct message");
    expect(b.closest("section")).toContainElement(screen.getByRole("heading", { name: /^Direct Messages/ }));
  });

  it("lists people, then your agents, then other people's, hides an ended agent of another person and focuses the search", async () => {
    await openForm();
    const d = screen.getByRole("dialog");
    expect(within(d).getByRole("heading", { level: 3, name: "People" })).toBeInTheDocument();
    expect(within(d).getByRole("heading", { level: 3, name: "Your agents" })).toBeInTheDocument();
    expect(within(d).getByRole("heading", { level: 3, name: "Other people's agents" })).toBeInTheDocument();
    expect(within(d).getAllByRole("checkbox").map((r) => (r as HTMLInputElement).value)).toEqual(["p:Maya", "a:s-dash", "a:s-docs", "a:s-blocked"]);
    expect(within(d).queryByText(/old-agent/)).toBeNull();
    expect(within(d).getByLabelText(/claude-dashboard/)).toBeEnabled();
    expect(d).toHaveTextContent("Your orchestrator, running");
    expect(dlg().getByLabelText("Find a person or an agent")).toHaveFocus();
    expect(d).toHaveTextContent("Between people only, a direct message is read by them alone and an Admin cannot read it.");
    expect(d).toHaveTextContent("whether or not an orchestrator of theirs is running");
  });

  it("shows another person's agent disabled, and says it cannot be added yet", async () => {
    await openForm();
    expect(dlg().getByLabelText(/release-bot/)).toBeDisabled();
    expect(dlg().getByLabelText(/docs-writer/)).toBeDisabled();
    expect(screen.getByRole("dialog")).toHaveTextContent("Adding another person's agent is not available yet.");
  });

  it("searches as it is typed, asking the server, and says when nothing matches", async () => {
    const { chat } = await openForm();
    fireEvent.change(dlg().getByLabelText("Find a person or an agent"), { target: { value: "docs" } });
    await flush();
    expect(chat.api.directTargets).toHaveBeenLastCalledWith("docs");
    expect(chat.api.chatPeople).toHaveBeenLastCalledWith("docs");
    expect(dlg().getAllByRole("checkbox").map((r) => (r as HTMLInputElement).value)).toEqual(["a:s-docs"]);
    expect(screen.queryByRole("heading", { level: 3, name: "Your agents" })).toBeNull();
    fireEvent.change(dlg().getByLabelText("Find a person or an agent"), { target: { value: "zzz" } });
    await flush();
    expect(screen.getByRole("dialog")).toHaveTextContent("No person or agent matches that.");
  });

  it("says so when there is no one to message", async () => {
    const w = chanWorld();
    w.overview.people = [{ name: "Ed", you: true }];
    w.targets = [];
    await openForm(fakeChat(w));
    expect(screen.getByRole("dialog")).toHaveTextContent("There is no one to message yet.");
  });

  it("lists a person who has no orchestrator running, so they can be messaged", async () => {
    const w = chanWorld();
    w.targets = [];
    await openForm(fakeChat(w));
    expect(dlg().getByRole("checkbox", { name: "Maya" })).toBeEnabled();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Choose who to message.");
  });

  it("says what went wrong when the list cannot be read", async () => {
    const chat = withTargets();
    chat.api.directTargets.mockRejectedValueOnce(new RespondError(500, { error: "The store is busy." }));
    await openForm(chat);
    expect(dlg().getByRole("alert")).toHaveTextContent("Could not read who you can message: The store is busy. Try again.");
  });

  it("asks who to message, then for the first message, before it sends anything", async () => {
    const { chat } = await openForm();
    fireEvent.click(sendBtn());
    await flush();
    expect(dlg().getByRole("alert")).toHaveTextContent("Choose at least one person or agent.");
    expect(dlg().getByLabelText("Find a person or an agent")).toHaveFocus();
    fireEvent.click(dlg().getByLabelText(/claude-dashboard/));
    fireEvent.click(sendBtn());
    await flush();
    expect(dlg().getByRole("alert")).toHaveTextContent("Write the first message.");
    expect(dlg().getByLabelText("Message")).toHaveFocus();
    expect(chat.api.sendDm).not.toHaveBeenCalled();
  });

  it("opens a conversation with a person who has no orchestrator running, sends the first message and shows it", async () => {
    const w = chanWorld();
    w.targets = [];
    const chat = fakeChat(w);
    await openForm(chat);
    fireEvent.click(dlg().getByRole("checkbox", { name: "Maya" }));
    expect(screen.getByTestId("dm-summary")).toHaveTextContent("To Maya.");
    fireEvent.change(dlg().getByLabelText("Message"), { target: { value: " are you around? " } });
    fireEvent.click(sendBtn());
    await flush();
    expect(chat.api.openConversation).toHaveBeenCalledWith([{ kind: "person", name: "Maya" }], "are you around?");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("chat-conversation")).toHaveTextContent("are you around?");
    expect(screen.getByTestId("chat-conversation-privacy")).toHaveTextContent("Only you and Maya can read this. An Admin cannot.");
    expect(screen.getByText("Sent to Maya.")).toBeInTheDocument();
  });

  it("says an Admin can read it when an agent is ticked, and that it makes a conversation of everyone chosen", async () => {
    await openForm();
    fireEvent.click(dlg().getByRole("checkbox", { name: "Maya" }));
    expect(screen.queryByTestId("dm-agent-warn")).toBeNull();
    fireEvent.click(dlg().getByLabelText(/claude-dashboard/));
    expect(screen.getByTestId("dm-agent-warn")).toHaveTextContent("An agent is in this conversation, so an Admin can read it.");
    expect(screen.getByTestId("dm-summary")).toHaveTextContent("To Maya and claude-dashboard. This makes a conversation of 3 with you.");
  });

  it("sends to your own agent, opens the conversation and says so", async () => {
    const { chat } = await openForm();
    fireEvent.click(dlg().getByLabelText(/claude-dashboard/));
    fireEvent.change(dlg().getByLabelText("Message"), { target: { value: " hello there " } });
    fireEvent.click(sendBtn());
    await flush();
    expect(chat.api.sendDm).toHaveBeenCalledWith("me", "s-dash", "hello there");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: /claude-dashboard/ })).toBeInTheDocument();
    expect(screen.getByText("Sent to claude-dashboard.")).toBeInTheDocument();
  });


  it("says what could not be delivered when the server sent the message but skipped or failed an agent", async () => {
    const chat = withTargets();
    chat.api.sendDm.mockResolvedValueOnce({ ok: true as const, message: dmsg("y1", ME, agent("s-dash", "claude-dashboard"), "hi", { state: "queued" }), skipped: [{ name: "claude-dashboard", why: "Its link is paused." }], errors: [{ name: "x", error: "no route" }] });
    await openForm(chat);
    fireEvent.click(dlg().getByLabelText(/claude-dashboard/));
    fireEvent.change(dlg().getByLabelText("Message"), { target: { value: "hi" } });
    fireEvent.click(sendBtn());
    await flush();
    expect(screen.getByText("Sent, but x: no route Its link is paused.")).toBeInTheDocument();
  });

  it("shows the server's refusal in the banner and keeps the form, with the draft", async () => {
    const { chat } = await openForm();
    chat.api.sendDm.mockRejectedValueOnce(new RespondError(422, { ok: false, error: "claude-dashboard's reporter does not take messages from Podium." }));
    fireEvent.click(dlg().getByLabelText(/claude-dashboard/));
    fireEvent.change(dlg().getByLabelText("Message"), { target: { value: "hello" } });
    fireEvent.click(sendBtn());
    await flush();
    expect(dlg().getByRole("alert")).toHaveTextContent("claude-dashboard's reporter does not take messages from Podium.");
    expect(dlg().getByLabelText("Message")).toHaveValue("hello");
    chat.api.sendDm.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(sendBtn());
    await flush();
    expect(dlg().getByRole("alert")).toHaveTextContent("Could not send the message: the server did not answer. Nothing was sent. Try again.");
  });

  it("closes on Cancel, Escape and the dimmed area, giving the focus back to the button", async () => {
    const { btn } = await openForm();
    for (const close of [() => fireEvent.click(dlg().getByRole("button", { name: "Cancel" })), () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }), () => fireEvent.mouseDown(screen.getByRole("dialog").parentElement!)]) {
      if (!screen.queryByRole("dialog")) {
        btn.focus();
        fireEvent.click(btn);
        await flush();
      }
      close();
      await tick();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(btn).toHaveFocus();
    }
  });

  it("ignores an answer to an older search, whether it lands or fails after the newer one", async () => {
    const chat = withTargets();
    let late: (v: { ok: true; targets: DirectTarget[] }) => void = () => {};
    let lateFail: (e: unknown) => void = () => {};
    chat.api.directTargets.mockImplementation(async (q = "") => {
      if (q === "a") return new Promise((res) => (late = res));
      if (q === "b") return new Promise((_, rej) => (lateFail = rej));
      return { ok: true as const, targets: TARGETS.filter((t) => t.name.includes(q)) };
    });
    await openForm(chat);
    fireEvent.change(dlg().getByLabelText("Find a person or an agent"), { target: { value: "a" } });
    fireEvent.change(dlg().getByLabelText("Find a person or an agent"), { target: { value: "b" } });
    fireEvent.change(dlg().getByLabelText("Find a person or an agent"), { target: { value: "docs" } });
    await flush();
    expect(dlg().getAllByRole("checkbox").map((r) => (r as HTMLInputElement).value)).toEqual(["a:s-docs"]);
    await act(async () => {
      late({ ok: true, targets: [] });
      lateFail(new Error("offline"));
    });
    expect(dlg().getAllByRole("checkbox").map((r) => (r as HTMLInputElement).value)).toEqual(["a:s-docs"]);
    expect(dlg().queryByText(/Could not read who you can message/)).toBeNull();
  });


  it("is not offered to an Admin who is reading a person", async () => {
    const w = chanWorld();
    w.overview.me = { name: "Root", admin: true, person: false };
    w.overview.people = [{ name: "Ed", you: false }, { name: "Maya", you: false }];
    w.owners = { Maya: { channels: [channelOf("general", { can: ADMIN_CAN })], directs: [] } };
    page({ chat: fakeChat(w), me: ROOT });
    await flush();
    fireEvent.change(screen.getByLabelText("Read a person's conversations"), { target: { value: "Maya" } });
    await flush();
    expect(screen.getByRole("heading", { name: /^Direct Messages/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New direct message" })).toBeNull();
  });

  it("passes the axe rules jsdom can judge, with an error showing", async () => {
    vi.useRealTimers();
    await openForm();
    fireEvent.click(sendBtn());
    await flush();
    const r = await axe.run(screen.getByRole("dialog"), AXE_RULES);
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});

describe("a refusal that is not about a field (#1035)", () => {
  const dlg = () => within(screen.getByRole("dialog"));
  const anyInvalid = () => screen.getByRole("dialog").querySelectorAll('[aria-invalid="true"]').length;
  const limited = () => new RespondError(429, { ok: false, error: "Too many requests. Wait a minute and try again." });

  it("in create mode shows a 429 in the banner, focuses the banner and marks no field invalid", async () => {
    const chat = fakeChat(chanWorld());
    chat.api.createChannel.mockRejectedValueOnce(limited());
    page({ chat });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "New channel" }));
    await tick();
    fireEvent.change(dlg().getByLabelText("Name"), { target: { value: "fine-name" } });
    fireEvent.click(dlg().getByRole("button", { name: "Create channel" }));
    await flush();
    const banner = dlg().getByRole("alert");
    expect(banner).toHaveTextContent("Too many requests. Wait a minute and try again.");
    expect(banner).toHaveFocus();
    expect(anyInvalid()).toBe(0);
  });

  it("in edit mode shows a 429 in the banner, keeps the focus in the dialog and never marks the disabled name", async () => {
    const chat = fakeChat(chanWorld());
    chat.api.describeChannel.mockRejectedValueOnce(limited());
    page({ chat });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for mine-chan" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit description…" }));
    await tick();
    fireEvent.click(dlg().getByRole("button", { name: "Save description" }));
    await flush();
    const banner = dlg().getByRole("alert");
    expect(banner).toHaveTextContent("Too many requests. Wait a minute and try again.");
    expect(banner).toHaveFocus();
    expect(dlg().getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
    expect(anyInvalid()).toBe(0);
  });

  it("in edit mode puts an invalid description on the description, and a network failure in the banner", async () => {
    const chat = fakeChat(chanWorld());
    chat.api.describeChannel.mockRejectedValueOnce(new RespondError(422, { ok: false, error: "The description is too long.", code: "invalid" }));
    page({ chat });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Actions for mine-chan" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit description…" }));
    await tick();
    fireEvent.click(dlg().getByRole("button", { name: "Save description" }));
    await flush();
    expect(dlg().getByLabelText("Description")).toHaveAttribute("aria-invalid", "true");
    expect(dlg().getByLabelText("Description")).toHaveFocus();
    expect(dlg().getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
    chat.api.describeChannel.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(dlg().getByRole("button", { name: "Save description" }));
    await flush();
    expect(dlg().getByRole("alert")).toHaveFocus();
    expect(anyInvalid()).toBe(0);
  });

  it("an unknown reason in create mode is a banner too, and a reserved name still marks the name", async () => {
    const chat = fakeChat(chanWorld());
    chat.api.createChannel.mockRejectedValueOnce(new RespondError(409, { ok: false, error: "Something else.", code: "mystery" }));
    page({ chat });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "New channel" }));
    await tick();
    fireEvent.change(dlg().getByLabelText("Name"), { target: { value: "general" } });
    fireEvent.click(dlg().getByRole("button", { name: "Create channel" }));
    await flush();
    expect(dlg().getByRole("alert")).toHaveFocus();
    expect(anyInvalid()).toBe(0);
    chat.api.createChannel.mockRejectedValueOnce(new RespondError(422, { ok: false, error: "general is built in.", code: "reserved" }));
    fireEvent.click(dlg().getByRole("button", { name: "Create channel" }));
    await flush();
    expect(dlg().getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    expect(dlg().getByLabelText("Name")).toHaveFocus();
  });
});

describe("message rows, one bubble, dividers and code blocks (#1232)", () => {
  const MIN = 60_000;
  const DAY = 86_400_000;
  const general = (messages: ChannelMessage[], unread = 0) => {
    const w = world();
    w.channels.general = { messages };
    w.overview.channels = w.overview.channels.map((c) => (c.id === "general" ? { ...c, unread, messages: messages.length } : c));
    return fakeChat(w);
  };
  const maya = (id: string, text: string, at: number, over: Partial<ChannelMessage> = {}) => cmsg(id, text, { mine: false, authorName: "Maya", authorRef: "Maya", createdAt: at, updatedAt: at, ...over });
  const rows = () => within(thread()).getAllByTestId("chat-message");
  const settle = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });

  it("shares one avatar, name and time across a run, and starts another for a new sender, a gap over five minutes or a new day", async () => {
    page({
      chat: general([
        maya("a", "first", T0 - DAY - 5 * MIN),
        maya("b", "second", T0 - 9 * MIN),
        maya("c", "third", T0 - 7 * MIN),
        maya("d", "after a gap", T0 - MIN),
        cmsg("e", "mine", { createdAt: T0 - 30_000 }),
      ]),
    });
    await flush();
    await open("c:general");
    const r = rows();
    expect(r.map((x) => (x.classList.contains("cont") ? "cont" : "first"))).toEqual(["first", "first", "cont", "first", "first"]);
    expect(r[1]!.querySelector(".ch-av.person")).not.toBeNull();
    expect(r[1]!.querySelector(".who")).toHaveTextContent("Maya");
    expect(r[2]!.querySelector(".ch-av, .who, .at")).toBeNull();
    expect(r[2]!.querySelector(".ch-gut")).toHaveTextContent(/^\d\d:\d\d$/);
    expect(r[2]!.querySelector(".ch-tx")).toHaveTextContent("third");
  });

  it("puts your messages on the right in the same bubble as everyone's, with the inverted disc and You", async () => {
    page({ chat: general([maya("a", "hello", T0 - 5 * MIN), cmsg("b", "hi back", { createdAt: T0 - 4 * MIN })]) });
    await flush();
    await open("c:general");
    const [theirs, mine] = rows();
    expect(theirs).not.toHaveClass("mine");
    expect(mine).toHaveClass("mine");
    expect(mine!.querySelector(".ch-av.me")).not.toBeNull();
    expect(mine!.querySelector(".who")).toHaveTextContent("You");
    expect(mine!.querySelector(".ch-tx")!.className).toBe(theirs!.querySelector(".ch-tx")!.className);
  });

  it("draws an agent as a tile with its model and state, and says Agent and the model beside the name", async () => {
    page({ chat: general([cmsg("a", "On it.", { mine: false, authorKind: "orchestrator", authorName: "Tester", authorRef: "s-tester", createdAt: T0 - MIN })]) });
    await flush();
    await open("c:general");
    const m = rows()[0]!;
    expect(m.querySelector(".ch-av.agent")).not.toBeNull();
    expect(m.querySelector(".chip.model")).toHaveTextContent(/^Agent · /);
  });

  it("draws a day divider for Yesterday and Today, and a New line at the first unread message with the word", async () => {
    page({ chat: general([maya("a", "old", T0 - DAY), maya("b", "read", T0 - 3 * MIN), maya("c", "unread one", T0 - 2 * MIN), maya("d", "unread two", T0 - MIN)], 2) });
    await flush();
    await open("c:general");
    const flow = [...thread().querySelectorAll("ol.ch-msgs > li")].map((li) => (li.classList.contains("ch-day") ? `day:${li.textContent}` : li.classList.contains("ch-newline") ? `new:${li.textContent}` : `msg:${li.querySelector(".ch-tx")?.textContent}`));
    expect(flow).toEqual(["day:Yesterday", "msg:old", "day:Today", "msg:read", "new:New", "msg:unread one", "msg:unread two"]);
  });

  it("draws no New line when nothing was unread, and keeps it where it was after the thread is read", async () => {
    const p = page({ chat: general([maya("a", "one", T0 - 3 * MIN), maya("b", "two", T0 - 2 * MIN), maya("c", "three", T0 - MIN)], 1) });
    await flush();
    await open("c:general");
    expect(thread().querySelectorAll(".ch-newline")).toHaveLength(1);
    p.chat.w.overview.channels = p.chat.w.overview.channels.map((c) => (c.id === "general" ? { ...c, unread: 0 } : c));
    p.signal();
    await flush();
    expect(thread().querySelectorAll(".ch-newline")).toHaveLength(1);
    await open("c:group");
    expect(thread().querySelectorAll(".ch-newline")).toHaveLength(0);
  });

  it("draws a fenced block as text in a focusable monospace block with its language word, and a tag in a message as text", async () => {
    const text = "run it:\n```sh\nnpm test <script>alert(1)</script>\n```\ndone `x`";
    page({ chat: general([maya("a", text, T0 - MIN)]) });
    await flush();
    await open("c:general");
    const block = within(thread()).getByTestId("chat-code");
    const pre = block.querySelector("pre")!;
    expect(pre).toHaveAttribute("tabindex", "0");
    expect(pre.querySelector("code")!.textContent).toBe("npm test <script>alert(1)</script>");
    expect(block).toHaveTextContent("sh");
    expect(thread().querySelector("script")).toBeNull();
    expect(rows()[0]!.querySelector(".ch-inline")).toHaveTextContent("x");
    // The line break against the block is its edge, not a blank line.
    expect(rows()[0]!.querySelector(".ch-tx")!.firstChild!.textContent).toBe("run it:");
  });

  it("copies a block and says Copied, or says Select and copy when the clipboard is refused or missing", async () => {
    page({ chat: general([maya("a", "```\nls\n```", T0 - MIN)]) });
    await flush();
    await open("c:general");
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const copy = () => within(thread()).getByRole("button", { name: /Copy|Copied|Select and copy/ });
    fireEvent.click(copy());
    await flush();
    expect(writeText).toHaveBeenCalledWith("ls");
    expect(copy()).toHaveTextContent("Copied");
    writeText.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(copy());
    await flush();
    expect(copy()).toHaveTextContent("Select and copy");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    fireEvent.click(copy());
    await flush();
    expect(copy()).toHaveTextContent("Select and copy");
    await settle();
    await settle();
  });

  it("shows a message that was not delivered in the critical color with the icon and the words", async () => {
    page({ chat: general([cmsg("a", "go @Tester@ci-runner-01", { mentions: [{ typed: "Tester@ci-runner-01", sessionId: "s-tester", state: "not-delivered", why: "it ended", stateAt: T0 }] })]) });
    await flush();
    await open("c:general");
    const bad = rows()[0]!.querySelector(".ds.bad")!;
    expect(bad).toHaveTextContent("Not delivered to Tester");
    expect(bad.querySelector("svg")).not.toBeNull();
  });

  describe("the live region", () => {
    const log = () => within(thread()).getByRole("log", { name: "Messages" });
    it("is a polite log of additions, and does not announce what loads with the conversation", async () => {
      page({ chat: general([maya("a", "history", T0 - MIN)]) });
      await flush();
      await open("c:general");
      expect(log()).toHaveAttribute("aria-live", "off");
      expect(log()).toHaveAttribute("aria-relevant", "additions");
      expect(log()).toHaveAttribute("aria-atomic", "false");
      await settle();
      expect(log()).toHaveAttribute("aria-live", "polite");
    });

    it("announces a message that arrives while the conversation is open", async () => {
      const p = page({ chat: general([maya("a", "history", T0 - MIN)]) });
      await flush();
      await open("c:general");
      await settle();
      p.chat.w.channels.general!.messages.push(maya("b", "arrived", T0));
      p.signal();
      await flush();
      expect(log()).toHaveAttribute("aria-live", "polite");
      expect(rows()).toHaveLength(2);
      await settle();
      expect(log()).toHaveAttribute("aria-live", "polite");
    });

    it("does not announce a message the person has just sent, a record line or earlier messages", async () => {
      const w = world();
      w.channels.general = { messages: [maya("a", "history", T0 - MIN)] };
      const p = page({ chat: fakeChat(w) });
      await flush();
      await open("c:general");
      await settle();
      w.channels.general!.messages.push(cmsg("m", "mine", { createdAt: T0 }));
      p.signal();
      await flush();
      expect(log()).toHaveAttribute("aria-live", "off");
      await settle();
      expect(log()).toHaveAttribute("aria-live", "polite");
    });
    it("does not announce earlier messages a person asks for", async () => {
      page();
      await flush();
      await open("d:dm:s-dash|s-tester");
      await settle();
      expect(log()).toHaveAttribute("aria-live", "polite");
      fireEvent.click(within(thread()).getByRole("button", { name: "Earlier messages" }));
      await flush();
      expect(within(thread()).getAllByTestId("chat-message")[0]).toHaveTextContent("An older message.");
      expect(log()).toHaveAttribute("aria-live", "off");
      await settle();
      expect(log()).toHaveAttribute("aria-live", "polite");
    });

    it("does not announce a record line an Admin's reading leaves", async () => {
      const w = world();
      const p = page({ chat: fakeChat(w) });
      await flush();
      await open("d:dm:s-dash|s-tester");
      await settle();
      w.reads = { "s-dash|s-tester": [{ admin: "Root", startedAt: T0, lastSeenAt: T0 }] };
      p.signal();
      await flush();
      expect(within(thread()).getByTestId("chat-record")).toBeInTheDocument();
      expect(log()).toHaveAttribute("aria-live", "off");
      await settle();
    });
  });
});

// ---- The sidebar redesign (#1234, mockup/podium-chat-redesign.html) ---------------------------------------------------------
describe("the redesigned sidebar", () => {
  const nav = () => screen.getByRole("navigation", { name: "Chat" });
  const section = (id: string) => nav().querySelector(`section:has(#sec-${id})`) as HTMLElement;
  const fold = (id: string) => within(section(id)).getAllByRole("button")[0]!;

  it("folds a section from its title: aria-expanded flips, the count stays, and the others do not move", async () => {
    page();
    await flush();
    const f = fold("ch");
    expect(f).toHaveAttribute("aria-expanded", "true");
    expect(f).toHaveAttribute("aria-controls", "list-ch");
    expect(nav().querySelector("#list-ch")).toBeInTheDocument();
    fireEvent.click(f);
    expect(f).toHaveAttribute("aria-expanded", "false");
    expect(section("ch")).toHaveClass("shut");
    expect(section("dm")).not.toHaveClass("shut");
    expect(f.querySelector(".ch-count")).toHaveTextContent("2");
    fireEvent.click(f);
    expect(f).toHaveAttribute("aria-expanded", "true");
    expect(section("ch")).not.toHaveClass("shut");
  });

  it("counts the rows of each section in its title", async () => {
    page();
    await flush();
    expect(fold("ch").querySelector(".ch-count")).toHaveTextContent("2");
    expect(fold("dm").querySelector(".ch-count")).toHaveTextContent("3");
    // three orchestrators and the one other person
    expect(fold("pe").querySelector(".ch-count")).toHaveTextContent("4");
  });

  it("shows the + tip on hover and on keyboard focus, takes no tab stop of its own, and hides it on blur", async () => {
    page();
    await flush();
    const btn = screen.getByRole("button", { name: "New channel" });
    const wrap = btn.closest(".ch-addwrap") as HTMLElement;
    expect(wrap).not.toHaveAttribute("tabindex");
    const tip = within(wrap).getByRole("tooltip", { hidden: true });
    expect(tip).toHaveTextContent("Create a channel");
    expect(tip).not.toBeVisible();
    fireEvent.mouseEnter(wrap);
    expect(tip).toBeVisible();
    fireEvent.mouseLeave(wrap);
    expect(tip).not.toBeVisible();
    fireEvent.focus(btn);
    expect(tip).toBeVisible();
    fireEvent.blur(btn);
    expect(tip).not.toBeVisible();
    expect(btn).toHaveAttribute("aria-describedby", expect.stringContaining(tip.id));
  });

  it("gives an Admin who reads a person no + in Direct Messages and a + in Channels", async () => {
    const w = world();
    w.overview.me = { name: "Root", admin: true, person: false };
    page({ chat: fakeChat(w), me: ROOT });
    await flush();
    expect(screen.getByRole("button", { name: "New channel" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New direct message" })).toBeNull();
  });

  it("draws one agent's tile for a conversation with one agent, and an overlapped pair for two parties", async () => {
    const w = world();
    const across = direct({ ...ME, sessionId: "person:maya", name: "Maya Kim" }, agent("s-mb", "maya-main", "maya-mbp"), { thread: "dm:person:maya|s-mb", owner: "Ed", cross: { person: "Maya Kim", owner: "Ed", link: "open", viewerIs: "owner" } });
    w.overview.directs = [...w.overview.directs, across];
    page({ chat: fakeChat(w) });
    await flush();
    const own = rowBtn("d:dm:person:ed|s-notes");
    expect(own.querySelector(".ch-av-pair")).toBeNull();
    expect(own.querySelector(".ch-av.agent .ch-av-st")).toBeInTheDocument();
    const link = rowBtn("d:dm:s-dash|s-tester");
    expect(link.querySelectorAll(".ch-av-pair .ch-av.agent")).toHaveLength(2);
    const cross = rowBtn("d:dm:person:maya|s-mb");
    const kinds = [...cross.querySelectorAll(".ch-av-pair .ch-av")].map((e) => (e.classList.contains("person") ? "person" : "agent"));
    expect(kinds).toEqual(["person", "agent"]);
    expect(cross.querySelector(".nm")).toHaveTextContent("Maya Kim, maya-main");
    expect(cross.querySelector(".sub")).toHaveTextContent("Maya Kim and your agent");
  });

  it("draws a plain conversation icon for a conversation with no agent in it", async () => {
    const w = world();
    w.overview.directs = [direct(ME, { ...ME, sessionId: "person:x", name: "Xi" }, { thread: "dm:person:ed|person:x" })];
    page({ chat: fakeChat(w) });
    await flush();
    const r = rowBtn("d:dm:person:ed|person:x");
    expect(r.querySelector(".ic-wrap svg")).toBeInTheDocument();
    expect(r.querySelector(".ch-av")).toBeNull();
  });

  it("marks a row with unread messages or mentions so its name is bold", async () => {
    page();
    await flush();
    expect(row("d:dm:s-dash|s-tester")).toHaveClass("un");
    expect(row("c:group")).toHaveClass("un");
    expect(row("c:general")).not.toHaveClass("un");
    expect(row("d:dm:person:ed|s-notes")).not.toHaveClass("un");
  });

  it("lists the other people in People and agents, not you, each with a menu that offers Message and Mention", async () => {
    page();
    await flush();
    expect(screen.queryByTestId("chat-row-p:Ed")).toBeNull();
    const r = row("p:Maya");
    expect(r.closest("section")).toContainElement(screen.getByRole("heading", { name: /^People and agents/ }));
    expect(r).toHaveTextContent("Maya");
    expect(r).toHaveTextContent("Person");
    expect(r.querySelector(".ch-av.person")).toBeInTheDocument();
    fireEvent.click(within(r).getByRole("button", { name: "Actions for Maya" }));
    const menu = screen.getByTestId("chat-menu");
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Message Maya", "Mention Maya"]);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByTestId("chat-menu")).toBeNull();
    fireEvent.contextMenu(r);
    expect(screen.getByTestId("chat-menu")).toBeInTheDocument();
  });

  describe("People and agents is paged ten at a time (#1272)", () => {
    const many = () => {
      const w = world();
      w.overview.people = [{ name: "Ed", you: true }, ...Array.from({ length: 14 }, (_, i) => ({ name: `Pat ${String(i + 1).padStart(2, "0")}`, you: false }))];
      return w;
    };
    const rows = () => Array.from(document.querySelectorAll("#list-pe > li")).map((li) => li.getAttribute("data-testid"));
    const pager = () => within(screen.getByRole("navigation", { name: "People and agents pages" }));

    it("shows ten rows and the standard footer, with Back off on the first page and Next off on the last", async () => {
      page({ chat: fakeChat(many()) });
      await flush();
      const sec = screen.getByRole("heading", { level: 2, name: /^People and agents/ }).closest("section")!;
      expect(rows()).toHaveLength(10);
      expect(within(sec).getByText("Showing 1–10 of 17")).toBeInTheDocument();
      expect(sec.querySelector(".ch-count")).toHaveTextContent("17");
      expect(pager().getByText("1 of 2")).toBeInTheDocument();
      expect(pager().getByRole("button", { name: "Back to the previous page" })).toBeDisabled();
      fireEvent.click(pager().getByRole("button", { name: "Next page" }));
      expect(rows()).toHaveLength(7);
      expect(within(sec).getByText("Showing 11–17 of 17")).toBeInTheDocument();
      expect(within(sec).getByRole("status")).toHaveTextContent("Page 2 of 2");
      expect(pager().getByRole("button", { name: "Next page" })).toBeDisabled();
      fireEvent.click(pager().getByRole("button", { name: "Back to the previous page" }));
      expect(rows()).toHaveLength(10);
    });

    it("puts the rows that need this person on the first page: a running agent and an agent with unread messages", async () => {
      page({ chat: fakeChat(many()) });
      await flush();
      expect(rows()).toContain("chat-row-a:s-dash");
      expect(rows()).toContain("chat-row-a:s-tester");
      expect(rows()).not.toContain("chat-row-p:Pat 14");
      fireEvent.click(pager().getByRole("button", { name: "Next page" }));
      expect(rows()).toContain("chat-row-p:Pat 14");
      expect(rows()).not.toContain("chat-row-a:s-dash");
    });

    // #1338: "needs this person" follows the whole of "a running agent": running, delegating and waiting for you, not done, idle on background work or heartbeat lost.
    it.each<[string, "above" | "below", Partial<ReturnType<typeof makeSession>>]>([
      ["running", "above", { status: "running" }],
      ["delegating", "above", { status: "running", agents: [makeAgent({ id: "a1", description: "Map call sites" })] }],
      ["waiting for you", "above", { status: "waiting", waitReason: "input" }],
      ["done", "below", { status: "done" }],
      ["idle on background work", "below", { status: "waiting", waitReason: null, background: { tasks: [{ type: "shell", description: "nightly build", status: "running" }], wakeAt: null } }],
      ["heartbeat lost", "below", { status: "stale" }],
    ])("puts an agent that is %s %s the idle rows that have Direct Messages", async (_word, where, over) => {
      const w = world();
      const idle = (id: string, name: string) => agent(id, name, "ed-mbp", { status: "done" });
      const [i1, i2] = [idle("s-i1", "Idle one"), idle("s-i2", "Idle two")];
      const info = (a: Party) => ({ sessionId: a.sessionId, name: a.name, machine: "ed-mbp", reporterKey: "k-ed-mbp", address: `${a.name}@ed-mbp`, status: "done" as const, waitReason: null, peers: true });
      w.overview.agents = [{ ...info(agent("s-x", "Mover")), status: "running", peers: true }, info(i1), info(i2)];
      w.overview.directs = [direct(ME, i1, { lastAt: T0 }), direct(ME, i2, { lastAt: T0 - 1000 })];
      w.overview.people = [{ name: "Ed", you: true }];
      page({ chat: fakeChat(w), sessions: [makeSession({ id: "s-x", name: "Mover", lastSeenAt: T0, owner: "Ed", ownerId: 1, machine: { name: "ed-mbp", id: "m1", os: "macOS 26.1" }, ...over })] });
      await flush();
      const idleRows = ["chat-row-a:s-i1", "chat-row-a:s-i2"];
      expect(rows()).toEqual(where === "above" ? ["chat-row-a:s-x", ...idleRows] :[...idleRows, "chat-row-a:s-x"]);
    });

    it("folds with the list: the footer and its page buttons go when the section is folded, and come back when it opens", async () => {
      page({ chat: fakeChat(many()) });
      await flush();
      const fold = within(screen.getByRole("heading", { level: 2, name: /^People and agents/ })).getByRole("button", { name: /^People and agents/ });
      expect(screen.getByRole("navigation", { name: "People and agents pages" })).toBeInTheDocument();
      fireEvent.click(fold);
      expect(screen.queryByRole("navigation", { name: "People and agents pages" })).toBeNull();
      expect(screen.queryByText(/^Showing 1–10 of 17$/)).toBeNull();
      fireEvent.click(fold);
      expect(screen.getByRole("navigation", { name: "People and agents pages" })).toBeInTheDocument();
    });

    it("says ten a page when everyone fits on one page", async () => {
      page();
      await flush();
      const sec = screen.getByRole("heading", { level: 2, name: /^People and agents/ }).closest("section")!;
      expect(within(sec).getByText("Showing 1–4 of 4")).toBeInTheDocument();
      expect(within(sec).getByText("10 per page")).toBeInTheDocument();
      expect(screen.queryByRole("navigation", { name: "People and agents pages" })).toBeNull();
    });

    it("opens New direct message from the + in People and agents, the same form as the one in Direct Messages", async () => {
      page();
      await flush();
      const heading = screen.getByRole("heading", { level: 2, name: /^People and agents/ });
      const btn = within(heading).getByRole("button", { name: "New direct message" });
      expect(btn).toHaveAccessibleDescription("Start a direct message");
      fireEvent.click(btn);
      await flush();
      expect(screen.getByRole("dialog", { name: "New direct message" })).toBeInTheDocument();
    });
  });

  it("opens New direct message with the person ticked, from the row and from its menu", async () => {
    const w = world();
    w.targets = TARGETS;
    const chat = fakeChat(w);
    page({ chat });
    await flush();
    fireEvent.click(rowBtn("p:Maya"));
    await flush();
    const dlg = within(screen.getByRole("dialog", { name: "New direct message" }));
    // The person is chosen, whether or not an orchestrator of theirs is running, and the message box is the next thing to write in.
    expect(dlg.getByRole("checkbox", { name: "Maya" })).toBeChecked();
    expect(dlg.getByLabelText("Find a person or an agent")).toHaveValue("");
    fireEvent.change(dlg.getByLabelText("Message"), { target: { value: "half a draft" } });
    fireEvent.click(dlg.getByRole("button", { name: "Cancel" }));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(within(row("p:Maya")).getByRole("button", { name: "Actions for Maya" }));
    fireEvent.click(within(screen.getByTestId("chat-menu")).getByRole("menuitem", { name: "Message Maya" }));
    await flush();
    expect(within(screen.getByRole("dialog")).getByRole("checkbox", { name: "Maya" })).toBeChecked();
    // Closing reset the draft: this dialog starts with an empty message box.
    expect(within(screen.getByRole("dialog")).getByLabelText("Message")).toHaveValue("");
  });



  it("offers Message on a person with no orchestrator running, and the dialog lets you send to them", async () => {
    const w = world();
    w.targets = [];
    page({ chat: fakeChat(w) });
    await flush();
    fireEvent.click(rowBtn("p:Maya"));
    await flush();
    expect(within(screen.getByRole("dialog")).getByRole("checkbox", { name: "Maya" })).toBeChecked();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("has no orchestrator that takes a message");
  });

  describe("a row's menu placement", () => {
    const rects = (menuBottom: number) =>
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const r = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
        if (this.classList.contains("ch-side")) return r(0, 100);
        if (this.classList.contains("ch-menu")) return r(menuBottom - 40, menuBottom);
        if (this.classList.contains("ch-item")) return r(menuBottom - 70, menuBottom - 40);
        return r(0, 0);
      });
    afterEach(() => vi.restoreAllMocks());

    it("opens under the row", async () => {
      rects(60);
      page();
      await flush();
      fireEvent.click(within(row("c:general")).getByRole("button", { name: "Actions for General" }));
      expect(screen.getByTestId("chat-menu")).not.toHaveClass("up");
    });

    it("flips up when it would run past the bottom of the sidebar", async () => {
      rects(300);
      page();
      await flush();
      fireEvent.click(within(row("c:general")).getByRole("button", { name: "Actions for General" }));
      expect(screen.getByTestId("chat-menu")).toHaveClass("up");
    });
  });
});


describe("the menu on a sender's avatar (#1235)", () => {
  const MIN = 60_000;
  const maya = (id: string, text: string, over: Partial<ChannelMessage> = {}) => cmsg(id, text, { mine: false, authorName: "Maya", authorRef: "Maya", createdAt: T0 - 9 * MIN, updatedAt: T0 - 9 * MIN, ...over });
  const tester = (id: string, text: string) => cmsg(id, text, { mine: false, authorKind: "orchestrator", authorName: "Tester", authorRef: "s-tester", createdAt: T0 - 8 * MIN, updatedAt: T0 - 8 * MIN });
  const generalWith = (messages: ChannelMessage[], targets: DirectTarget[] = []) => {
    const w = world();
    w.channels.general = { messages };
    w.overview.channels = w.overview.channels.map((c) => (c.id === "general" ? { ...c, messages: messages.length } : c));
    w.targets = targets;
    return fakeChat(w);
  };
  const msgs = () => within(thread()).getAllByTestId("chat-message");
  const gutOf = (m: HTMLElement) => m.querySelector(".ch-gut") as HTMLElement;
  const item = (name: string) => within(screen.getByTestId("chat-menu")).getByRole("menuitem", { name });
  const items = () => within(screen.getByTestId("chat-menu")).getAllByRole("menuitem").map((i) => i.textContent);

  it("offers Message and Mention on a person's avatar, and Message opens New direct message with her chosen", async () => {
    page({ chat: generalWith([maya("a", "hello")], TARGETS.slice(0, 2)) });
    await flush();
    fireEvent.contextMenu(gutOf(msgs()[0]!), { clientX: 120, clientY: 200 });
    expect(items()).toEqual(["Message Maya", "Mention Maya"]);
    // It hangs at the pointer, fixed, inside the page's own wrapper.
    const menu = screen.getByTestId("chat-menu");
    expect(menu).toHaveClass("at");
    expect(menu).toHaveStyle({ left: "120px", top: "200px" });
    expect(menu.closest(".podium, .adminv")).not.toBeNull();
    fireEvent.click(item("Message Maya"));
    await flush();
    const dlg = within(screen.getByRole("dialog", { name: "New direct message" }));
    expect(dlg.getByRole("checkbox", { name: "Maya" })).toBeChecked();
  });

  it("opens the dialog with the person chosen when they have no orchestrator that takes a message", async () => {
    page({ chat: generalWith([maya("a", "hello")], []) });
    await flush();
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    fireEvent.click(item("Message Maya"));
    await flush();
    const dlg = within(screen.getByRole("dialog", { name: "New direct message" }));
    expect(dlg.getByRole("checkbox", { name: "Maya" })).toBeChecked();
    expect(dlg.queryByText(/has no orchestrator that takes a message/)).toBeNull();
  });

  it("writes the person's address at the caret in the message box and focuses it", async () => {
    page({ chat: generalWith([maya("a", "hello")]) });
    await flush();
    const box = screen.getByTestId("chat-box") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "ping later" } });
    box.setSelectionRange(4, 4);
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    fireEvent.click(item("Mention Maya"));
    await flush();
    expect(box.value).toBe("ping @Maya@console later");
    expect(box).toHaveFocus();
    expect(box.selectionStart).toBe("ping @Maya@console ".length);
    // A second Mention is a second request.
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    fireEvent.click(item("Mention Maya"));
    await flush();
    expect(box.value).toBe("ping @Maya@console @Maya@console later");
  });

  it("offers an agent Message, Mention and Open orchestration page, as its sidebar row does", async () => {
    page({ chat: generalWith([tester("t", "done")]) });
    await flush();
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    expect(items()).toEqual(["Message Tester", "Mention Tester", "Open orchestration page"]);
    expect(item("Open orchestration page")).toHaveAttribute("href", "#/?open=s-tester");
    fireEvent.click(item("Mention Tester"));
    await flush();
    expect((screen.getByTestId("chat-box") as HTMLTextAreaElement).value).toBe("@Tester@ci-runner-01 ");
  });

  it("starts a conversation with an agent the person owns, and finds one they do not by its name", async () => {
    const stranger = cmsg("z", "from elsewhere", { mine: false, authorKind: "orchestrator", authorName: "docs-writer", authorRef: "s-docs", createdAt: T0 - 7 * MIN, updatedAt: T0 - 7 * MIN });
    page({ chat: generalWith([tester("t", "done"), stranger], TARGETS.slice(0, 2)) });
    await flush();
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    fireEvent.click(item("Message Tester"));
    await flush();
    expect(within(thread()).getByRole("heading", { level: 2 })).toHaveTextContent("Tester");
    await open("c:general");
    fireEvent.contextMenu(gutOf(msgs()[1]!));
    fireEvent.click(item("Message docs-writer"));
    await flush();
    expect(within(screen.getByRole("dialog", { name: "New direct message" })).getByLabelText("Find a person or an agent")).toHaveValue("docs-writer");
  });

  it("gives your own avatar no sender's menu: it is your message's, with Pin message and nothing that messages you (#1036)", async () => {
    page({ chat: generalWith([cmsg("m", "mine", { createdAt: T0 - MIN, updatedAt: T0 - MIN })]) });
    await flush();
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    expect(screen.getByTestId("chat-menu")).toHaveAccessibleName("Your message");
    expect(items()).not.toContain("Message Ed");
    expect(items()).toContain("Pin message");
  });

  it("keeps the list to one tab stop, opens from the keyboard under the avatar, moves, closes on Esc with focus back, and on Tab", async () => {
    const list = Array.from({ length: 12 }, (_, i) => (i % 2 ? tester(`t${i}`, `t ${i}`) : maya(`m${i}`, `m ${i}`)));
    page({ chat: generalWith(list) });
    await flush();
    const all = msgs();
    expect(all.filter((m) => m.tabIndex === 0)).toHaveLength(1);
    all[0]!.focus();
    fireEvent.keyDown(all[0]!, { key: "ArrowDown" });
    expect(all[1]).toHaveFocus();
    spyRect(gutOf(all[1]!), { left: 40, bottom: 300, top: 260 });
    fireEvent.keyDown(all[1]!, { key: "ContextMenu" });
    const menu = screen.getByTestId("chat-menu");
    expect(menu).toHaveStyle({ left: "40px", top: "300px" });
    await waitFor(() => expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus());
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(within(menu).getAllByRole("menuitem")[1]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByTestId("chat-menu")).toBeNull();
    await waitFor(() => expect(all[1]).toHaveFocus());
    fireEvent.keyDown(all[1]!, { key: "F10", shiftKey: true });
    expect(screen.getByTestId("chat-menu")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId("chat-menu"), { key: "Tab" });
    expect(screen.queryByTestId("chat-menu")).toBeNull();
    vi.restoreAllMocks();
  });

  it("flips above the avatar near the bottom of the window and stays inside it", async () => {
    page({ chat: generalWith([maya("a", "hello")]) });
    await flush();
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.classList.contains("ch-menu") ? ({ top: 0, left: 0, bottom: 90, right: 200, width: 200, height: 90, x: 0, y: 0, toJSON: () => ({}) } as DOMRect) : ({ top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    });
    const bottom = window.innerHeight - 20;
    const el = gutOf(msgs()[0]!);
    fireEvent.contextMenu(el, { clientX: window.innerWidth - 5, clientY: bottom });
    const menu = screen.getByTestId("chat-menu");
    // Past the bottom and the right edge: it moves in, and sits above the pointer.
    expect(menu).toHaveStyle({ left: `${window.innerWidth - 208}px`, top: `${bottom - 90}px` });
    spy.mockRestore();
  });

  it("keeps Message everywhere, and Mention only in a channel: a Direct Message has no @", async () => {
    const w = world();
    w.dms["person:ed|s-notes"] = { messages: [dmsg("x1", NOTES, ME, "from the agent")] };
    page({ chat: fakeChat(w) });
    await flush();
    await open("d:dm:person:ed|s-notes");
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    expect(items()).toEqual(["Message infra-notes", "Open orchestration page"]);
  });

  it("gives an Admin reading a person no item that sends: a note for a person, the orchestration page for an agent", async () => {
    const w = world();
    w.overview.me = { name: "Root", admin: true, person: false };
    w.overview.channels = [channelOf("general")];
    w.overview.directs = [];
    w.overview.agents = [];
    w.overview.people = [{ name: "Ed", you: false }, { name: "Maya", you: false }];
    w.owners = { Maya: { channels: [channelOf("general"), channelOf("group", { thread: "group:maya", messages: 2 })], directs: [] } };
    w.channels.group = { messages: [maya("q1", "run the tests"), cmsg("q2", "On it.", { mine: false, authorKind: "orchestrator", authorName: "maya-api", authorRef: "m-1", createdAt: T0 - 8 * MIN, updatedAt: T0 - 8 * MIN })] };
    page({ chat: fakeChat(w), me: ROOT });
    await flush();
    fireEvent.change(screen.getByLabelText("Read a person's conversations"), { target: { value: "Maya" } });
    await flush();
    await open("c:group");
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    expect(screen.queryByTestId("chat-menu")).toBeNull();
    expect(screen.getByTestId("chat-menu-note")).toHaveTextContent("An Admin reading cannot send, so there is no Message or Mention.");
    fireEvent.keyDown(screen.getByTestId("chat-menu-note"), { key: "Escape" });
    fireEvent.contextMenu(gutOf(msgs()[1]!));
    expect(items()).toEqual(["Open orchestration page"]);
  });

  it("says so, and writes nothing, when the person has no address in the channel", async () => {
    const chat = generalWith([cmsg("o", "hi", { mine: false, authorName: "Zed", authorRef: "Zed", createdAt: T0 - MIN, updatedAt: T0 - MIN })]);
    page({ chat });
    await flush();
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    fireEvent.click(item("Mention Zed"));
    await flush();
    expect(screen.getByTestId("chat-action-error")).toHaveTextContent("Could not find an address for Zed in this channel. Nothing was written.");
    expect((screen.getByTestId("chat-box") as HTMLTextAreaElement).value).toBe("");
  });

  it("says so when the addresses cannot be read", async () => {
    const chat = generalWith([maya("a", "hello")]);
    chat.api.addresses.mockRejectedValueOnce(new RespondError(500, { error: "The store is busy." }));
    page({ chat });
    await flush();
    fireEvent.contextMenu(gutOf(msgs()[0]!));
    fireEvent.click(item("Mention Maya"));
    await flush();
    expect(screen.getByTestId("chat-action-error")).toHaveTextContent(/Could not read who can be mentioned/);
  });
});

/** Makes one element answer getBoundingClientRect with a place of its own; restored by vi.restoreAllMocks. */
function spyRect(el: Element, r: { left: number; top: number; bottom: number }) {
  const real = el.getBoundingClientRect.bind(el);
  vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => ({ ...real(), ...r, right: r.left + 40, width: 40, height: r.bottom - r.top, x: r.left, y: r.top, toJSON: () => ({}) }) as DOMRect);
}

// ---- Every Admin notice in the redesigned layout (#1238) -----------------------------------------------------------------------

describe("the notices a person gets, in the redesigned layout (#1238)", () => {
  it("tells the person in each place the layout draws: the tag on the row, the tag under the title, the red banner above the messages, and the record line among them", async () => {
    const w = world();
    w.overview.directs = [direct(DASH, TESTER, { adminReading: [live("Root")] })];
    w.reads = { "s-dash|s-tester": [{ admin: "Alex", startedAt: ago(200_000), lastSeenAt: ago(190_000) }] };
    page({ chat: fakeChat(w) });
    await flush();
    expect(within(row("d:dm:s-dash|s-tester")).getByTestId("chat-tag-reading")).toHaveTextContent("Admin reading");
    await open("d:dm:s-dash|s-tester");
    const head = thread().querySelector(".ch-head")!;
    expect(within(head as HTMLElement).getByTestId("chat-tag-reading")).toHaveTextContent("Admin reading");
    const banner = within(thread()).getByTestId("chat-reading-banner");
    expect(banner).toHaveClass("ch-nav", "ro", "crit");
    expect(head.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const list = thread().querySelector("ol.ch-msgs")!;
    expect(banner.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(list as HTMLElement).getByTestId("chat-record")).toHaveClass("ch-rec");
  });

  it("tells the person of an Admin's pause with the tag on the row, the tag under the title and the banner", async () => {
    const w = world();
    w.overview.directs = [direct(DASH, TESTER, { state: "paused", paused: true, pausedBy: "admin", pausedByAdmin: "Root" })];
    page({ chat: fakeChat(w) });
    await flush();
    expect(within(row("d:dm:s-dash|s-tester")).getByTestId("chat-tag-paused")).toHaveTextContent("Paused by an Admin");
    await open("d:dm:s-dash|s-tester");
    expect(within(thread().querySelector(".ch-head") as HTMLElement).getByTestId("chat-tag-paused")).toBeInTheDocument();
    expect(within(thread()).getByTestId("chat-admin-pause-banner")).toHaveClass("ch-nav", "ro", "crit");
  });
});

describe("conversations of people and agents (#1278)", () => {
  const convo = (over: Partial<ConversationInfo> = {}): ConversationInfo => ({
    id: "cnv_1",
    thread: "convo:cnv_1",
    members: [
      { kind: "person", name: "Ed", you: true, addedBy: null, address: "Ed@console", sessionId: null },
      { kind: "person", name: "Maya", you: false, addedBy: "Ed", address: "Maya@console", sessionId: null },
    ],
    hasAgent: false,
    unread: 2,
    mentions: 0,
    messages: 2,
    lastAt: T0,
    adminReading: [],
    ...over,
  });
  const cmessage = (id: string, text: string, you: boolean, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
    id,
    author: { kind: "person", name: you ? "Ed" : "Maya", you },
    text,
    createdAt: T0 - 60_000,
    editedAt: null,
    deletedAt: null,
    replyTo: null,
    canChange: you,
    changeWhy: null,
    deliveries: [],
    ...over,
  });
  const withConvo = (info: ConversationInfo = convo(), messages: ConversationMessage[] = [cmessage("k1", "can you look at my PR?", false), cmessage("k2", "yes, after standup", true)]) => {
    const w = world();
    w.overview.conversations = [info];
    w.convoMessages[info.id] = messages;
    return fakeChat(w);
  };

  it("lists a conversation with the other person's name, its unread count and no text", async () => {
    page({ chat: withConvo() });
    await flush();
    const r = row("v:cnv_1");
    expect(r.querySelector(".nm")).toHaveTextContent("Maya");
    expect(r.querySelector(".sub")).toHaveTextContent("Direct message");
    expect(r.querySelector(".unread")).toHaveAttribute("aria-label", "2 new");
    expect(r).not.toHaveTextContent("PR");
  });

  it("opens it, shows the messages, says an Admin cannot read it, and reads up to the newest", async () => {
    const chat = withConvo();
    page({ chat });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    const c = screen.getByTestId("chat-conversation");
    expect(within(c).getByRole("heading", { level: 2 })).toHaveTextContent("Maya");
    expect(within(c).getAllByTestId("chat-message")).toHaveLength(2);
    expect(within(c).getByText("can you look at my PR?")).toBeInTheDocument();
    expect(within(c).getByTestId("chat-conversation-privacy")).toHaveTextContent("Only you and Maya can read this. An Admin cannot.");
    expect(chat.api.markRead).toHaveBeenCalledWith("convo:cnv_1", "k2");
  });

  it("sends a message into it", async () => {
    const chat = withConvo();
    page({ chat });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    fireEvent.change(screen.getByLabelText("Message Maya"), { target: { value: "thanks" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await flush();
    expect(chat.api.sendConversation).toHaveBeenCalledWith("cnv_1", "thanks");
    expect(within(screen.getByTestId("chat-conversation")).getByText("thanks")).toBeInTheDocument();
  });

  // #1296: an open conversation reads on the console's signal like a thread does, and parses only what changed.
  it("reads the open conversation and the overview again on a chat signal, once each, and shows what they returned", async () => {
    const chat = withConvo();
    const p = page({ chat });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    const read = { overview: chat.api.overview.mock.calls.length, convo: chat.api.conversationMessages.mock.calls.length };
    chat.w.convoMessages.cnv_1 = [...chat.w.convoMessages.cnv_1!, cmessage("k3", "A message that came with the signal.", false)];
    p.signal();
    await flush();
    expect({ overview: chat.api.overview.mock.calls.length - read.overview, convo: chat.api.conversationMessages.mock.calls.length - read.convo }).toEqual({ overview: 1, convo: 1 });
    expect(within(screen.getByTestId("chat-conversation")).getByText("A message that came with the signal.")).toBeInTheDocument();
  });

  it("parses only the message that arrived in an open conversation, and the one that was edited, not the ones already on screen", async () => {
    const chat = withConvo(convo(), [cmessage("k1", "first", false), cmessage("k2", "second", true), cmessage("k3", "third", false)]);
    const p = page({ chat });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    const parse = vi.mocked(messageParts);
    parse.mockClear();
    chat.w.convoMessages.cnv_1 = [...chat.w.convoMessages.cnv_1!, cmessage("k4", "Only this one is new.", false)];
    p.signal();
    await flush();
    expect(screen.getByText("Only this one is new.")).toBeInTheDocument();
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockClear();
    chat.w.convoMessages.cnv_1 = chat.w.convoMessages.cnv_1!.map((m) => (m.id === "k2" ? { ...m, text: "second, edited on another console", editedAt: T0 } : m));
    p.signal();
    await flush();
    expect(screen.getByText("second, edited on another console")).toBeInTheDocument();
    expect(parse).toHaveBeenCalledTimes(1);
  });

  describe("editing and deleting your own message (#1296: the rows are memoized, so the actions must still reach the page's latest props)", () => {
    // Your message is the second row; a right-click opens the menu every other chat has (#1345).
    const chooseOwn = (name: string) => {
      fireEvent.contextMenu(within(screen.getByTestId("chat-conversation")).getAllByTestId("chat-message")[1]!, { clientX: 100, clientY: 100 });
      fireEvent.click(within(screen.getByRole("menu", { name: "Your message" })).getByRole("menuitem", { name }));
    };
    const opened = async () => {
      const chat = withConvo();
      const p = page({ chat });
      await flush();
      fireEvent.click(rowBtn("v:cnv_1"));
      await flush();
      return { chat, p, c: within(screen.getByTestId("chat-conversation")) };
    };

    it("saves an edit, keeps the box and what was typed while a signal reads the conversation again, and shows the saved text", async () => {
      const { chat, p, c } = await opened();
      chat.api.editConversationMessage.mockImplementation(async (id: string, mid: string, text: string) => {
        const m = { ...chat.w.convoMessages[id]!.find((x) => x.id === mid)!, text, editedAt: T0 };
        chat.w.convoMessages[id] = chat.w.convoMessages[id]!.map((x) => (x.id === mid ? m : x));
        return { ok: true as const, message: m };
      });
      chooseOwn("Edit message");
      fireEvent.change(c.getByRole("textbox", { name: "Edit your message" }), { target: { value: "yes, after lunch" } });
      p.signal();
      await flush();
      expect(c.getByRole("textbox", { name: "Edit your message" })).toHaveValue("yes, after lunch");
      fireEvent.click(c.getByRole("button", { name: "Save" }));
      await flush();
      expect(chat.api.editConversationMessage).toHaveBeenCalledWith("cnv_1", "k2", "yes, after lunch");
      expect(c.queryByRole("textbox", { name: "Edit your message" })).toBeNull();
      expect(c.getByText("yes, after lunch")).toBeInTheDocument();
      expect(c.getByText(/^edited /)).toBeInTheDocument();
    });

    it("closes the box on Cancel and on a save of the same text, without asking the server", async () => {
      const { chat, c } = await opened();
      chooseOwn("Edit message");
      fireEvent.click(c.getByRole("button", { name: "Cancel" }));
      expect(c.queryByRole("textbox", { name: "Edit your message" })).toBeNull();
      chooseOwn("Edit message");
      fireEvent.click(c.getByRole("button", { name: "Save" }));
      await flush();
      expect(c.queryByRole("textbox", { name: "Edit your message" })).toBeNull();
      expect(chat.api.editConversationMessage).not.toHaveBeenCalled();
    });

    it("shows the server's words when a save is refused, and a plain line when it did not answer, and keeps the box", async () => {
      const { chat, c } = await opened();
      chooseOwn("Edit message");
      fireEvent.change(c.getByRole("textbox", { name: "Edit your message" }), { target: { value: "changed" } });
      chat.api.editConversationMessage.mockRejectedValueOnce(new RespondError(409, { ok: false, error: "Podium has already sent this message to Tester, so it can no longer be changed." }));
      fireEvent.click(c.getByRole("button", { name: "Save" }));
      await flush();
      expect(c.getByRole("alert")).toHaveTextContent("Podium has already sent this message to Tester, so it can no longer be changed.");
      chat.api.editConversationMessage.mockRejectedValueOnce(new Error("offline"));
      fireEvent.click(c.getByRole("button", { name: "Save" }));
      await flush();
      expect(c.getByRole("alert")).toHaveTextContent("Could not save: the server did not answer. Your message is unchanged. Try again.");
      expect(c.getByRole("textbox", { name: "Edit your message" })).toHaveValue("changed");
    });

    it("deletes after the question, leaves the note a delete leaves, and says so when the server refuses", async () => {
      const { chat } = await opened();
      chat.api.deleteConversationMessage.mockRejectedValueOnce(new RespondError(409, { ok: false, error: "It is locked." }));
      chooseOwn("Delete message");
      const dialog = within(screen.getByRole("alertdialog"));
      fireEvent.click(dialog.getByRole("button", { name: "Delete message" }));
      await flush();
      expect(within(screen.getByRole("alertdialog")).getByRole("alert")).toHaveTextContent("It is locked.");
      chat.api.deleteConversationMessage.mockImplementationOnce(async (id: string, mid: string) => {
        const m = { ...chat.w.convoMessages[id]!.find((x) => x.id === mid)!, text: "", deletedAt: T0, canChange: false };
        chat.w.convoMessages[id] = chat.w.convoMessages[id]!.map((x) => (x.id === mid ? m : x));
        return { ok: true as const, message: m };
      });
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete message" }));
      await flush();
      expect(chat.api.deleteConversationMessage).toHaveBeenLastCalledWith("cnv_1", "k2");
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(within(screen.getByTestId("chat-conversation")).getByText("You deleted this message.")).toBeInTheDocument();
    });
  });

  // #1345: a Direct Message to a person is the same chat as every other one.
  describe("a Direct Message to a person looks and acts like every other chat (#1345)", () => {
    const opened = async (chat = withConvo()) => {
      const p = page({ chat });
      await flush();
      fireEvent.click(rowBtn("v:cnv_1"));
      await flush();
      return { chat, p, c: within(screen.getByTestId("chat-conversation")) };
    };

    it("has no Edit, Delete or Leave button among the messages or above the box", async () => {
      const { c } = await opened();
      expect(c.queryByRole("button", { name: "Edit message" })).toBeNull();
      expect(c.queryByRole("button", { name: "Delete message" })).toBeNull();
      expect(screen.getByTestId("chat-conversation").querySelector(".ch-own, .ch-actions")).toBeNull();
      expect(screen.getByTestId("chat-conversation").querySelector(".ch-composer")!.previousElementSibling?.querySelector("button")).toBeNull();
    });

    it("uses the thread's own layout classes, so its list scrolls and is padded like the others", async () => {
      await opened();
      const t = screen.getByTestId("chat-conversation");
      expect(t.querySelector(".ch-body")).not.toBeNull();
      expect(t.querySelector(".ch-scroll")).toBeNull();
      expect(t.querySelector(".ch-alert")).not.toBeNull();
    });

    it("says who can read it under the title, in the second line, and the count in the first", async () => {
      await opened();
      const subs = screen.getByTestId("chat-conversation").querySelectorAll(".ch-head > .sub");
      expect(subs).toHaveLength(2);
      expect(subs[0]).toHaveTextContent("2 messages");
      expect(subs[1]).toHaveTextContent("Only you and Maya can read this. An Admin cannot.");
    });

    it("keeps the lock on the privacy sentence's line (#1349)", () => {
      // jsdom lays nothing out, so this reads the rules: `.podium svg { display: block }` (fleet.css) put the lock on a line of its own, and the header's rule for an icon in a
      // line must beat it (and name .podium to do so) and make it inline.
      const css = readFileSync(resolve(import.meta.dirname, "chat.css"), "utf8");
      const m = css.match(/(?:^|\n)\.podium \.ch-head \.sub svg\s*\{([^}]*)\}/);
      expect(m).not.toBeNull();
      expect(m![1]).toMatch(/display:\s*inline-block/);
    });

    it("opens the menu on a right-click and from the keyboard on the focused message; another's message has Pin message and its sender's items (#1036)", async () => {
      const { c } = await opened();
      const rows = c.getAllByTestId("chat-message");
      expect(fireEvent.contextMenu(rows[0]!)).toBe(false);
      expect(screen.queryByRole("menu", { name: "Your message" })).toBeNull();
      expect(within(screen.getByRole("menu", { name: "Message by Maya" })).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open thread", "Pin message", "Message Maya"]);
      fireEvent.keyDown(screen.getByRole("menu", { name: "Message by Maya" }), { key: "Escape" });
      await flush();
      expect(fireEvent.contextMenu(rows[1]!, { clientX: 130, clientY: 210 })).toBe(false);
      const m = screen.getByRole("menu", { name: "Your message" });
      expect(within(m).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Edit messageE", "Open thread", "Pin message", "Delete messageDel"]);
      expect(rows[1]).toHaveClass("menu-open");
      fireEvent.keyDown(m, { key: "Escape" });
      await flush();
      act(() => rows[1]!.focus());
      fireEvent.keyDown(rows[1]!, { key: "Enter" });
      expect(screen.getByRole("menu", { name: "Your message" })).toBeInTheDocument();
    });

    it("edits on E and asks before deleting on Delete, on the focused message", async () => {
      const { c } = await opened();
      const mine = () => c.getAllByTestId("chat-message")[1]!;
      act(() => mine().focus());
      fireEvent.keyDown(mine(), { key: "e" });
      expect(c.getByRole("textbox", { name: "Edit your message" })).toBeInTheDocument();
      fireEvent.click(c.getByRole("button", { name: "Cancel" }));
      act(() => mine().focus());
      fireEvent.keyDown(mine(), { key: "Delete" });
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    });

    it("moves to your latest message on Up in an empty box", async () => {
      const { c } = await opened();
      const box = c.getByLabelText("Message Maya");
      fireEvent.keyDown(box, { key: "ArrowUp" });
      expect(c.getAllByTestId("chat-message")[1]).toHaveFocus();
    });

    it("keeps the menu closed on a message the server will not let you change, and says why on E", async () => {
      const { c } = await opened(withConvo(convo(), [cmessage("k1", "locked", true, { canChange: false, changeWhy: "Podium has already sent this message to Tester, so it can no longer be changed." })]));
      const row0 = c.getAllByTestId("chat-message")[0]!;
      fireEvent.contextMenu(row0, { clientX: 1, clientY: 1 });
      expect(within(screen.getByRole("menu", { name: "Your message" })).getByRole("menuitem", { name: "Edit message" })).toHaveAttribute("aria-disabled", "true");
      fireEvent.keyDown(screen.getByRole("menu", { name: "Your message" }), { key: "Escape" });
      await flush();
      act(() => row0.focus());
      fireEvent.keyDown(row0, { key: "e" });
      expect(c.queryByRole("textbox", { name: "Edit your message" })).toBeNull();
      expect(screen.getByTestId("chat-msg-said")).toHaveTextContent("so it can no longer be changed");
    });

    it("opens the sender's menu on another person's avatar, with Message", async () => {
      const { c } = await opened();
      fireEvent.contextMenu(c.getAllByTestId("chat-message")[0]!.querySelector(".ch-gut")!, { clientX: 20, clientY: 20 });
      expect(within(screen.getByRole("menu", { name: "Actions for Maya" })).getByRole("menuitem", { name: "Message Maya" })).toBeInTheDocument();
    });

    it("pins through the conversation's own route, and shows the marker and the strip after the chat signal (#1036)", async () => {
      const { c, chat, p } = await opened();
      fireEvent.contextMenu(c.getAllByTestId("chat-message")[0]!);
      fireEvent.click(within(screen.getByRole("menu", { name: "Message by Maya" })).getByRole("menuitem", { name: "Pin message" }));
      await flush();
      const id = chat.w.convoMessages.cnv_1![0]!.id;
      expect(chat.api.pin).toHaveBeenCalledWith("/conversations/cnv_1", id, null, undefined);
      p.signal();
      await flush();
      expect(c.getAllByTestId("chat-message")[0]).toHaveClass("pn-on");
      expect(c.getByRole("region", { name: /^Pinned in / })).toBeInTheDocument();
      expect(c.getByTestId("chat-pin-count")).toHaveTextContent("1 pinned");
    });

    it("puts Leave conversation in the header, left of the members, and leaves from there", async () => {
      const { chat } = await opened();
      const top = screen.getByTestId("chat-conversation").querySelector(".ch-head-top") as HTMLElement;
      const leave = within(top).getByRole("button", { name: "Leave conversation" });
      const stack = within(top).getByTestId("chat-members-toggle");
      expect(leave.compareDocumentPosition(stack) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(leave);
      await flush();
      expect(chat.api.leaveConversation).toHaveBeenCalledWith("cnv_1");
      expect(screen.queryByTestId("chat-conversation")).toBeNull();
      expect(screen.getByText("You left the conversation.")).toBeInTheDocument();
    });

    it("gives its row in the list the same ... menu as the others, with Leave conversation", async () => {
      const { chat } = await opened();
      const more = within(row("v:cnv_1")).getByRole("button", { name: "Actions for Maya" });
      fireEvent.click(more);
      const m = screen.getByRole("menu", { name: "Actions for Maya" });
      fireEvent.click(within(m).getByRole("menuitem", { name: /Leave conversation/ }));
      await flush();
      expect(chat.api.leaveConversation).toHaveBeenCalledWith("cnv_1");
      expect(screen.queryByTestId("chat-conversation")).toBeNull();
      expect(screen.getByText("You left the conversation.")).toBeInTheDocument();
    });

    it("says so, and stays, when leaving fails", async () => {
      const chat = withConvo();
      chat.api.leaveConversation.mockRejectedValueOnce(new Error("offline"));
      await opened(chat);
      fireEvent.click(within(screen.getByTestId("chat-conversation").querySelector(".ch-head-top") as HTMLElement).getByRole("button", { name: "Leave conversation" }));
      await flush();
      expect(screen.getByTestId("chat-conversation")).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("Could not leave: the server did not answer. You are still in it. Try again.");
    });

    it("shows the start of an empty one with the people's avatars, as every other thread does", async () => {
      await opened(withConvo(convo(), []));
      const intro = screen.getByTestId("chat-intro");
      expect(intro.querySelector(".ch-intro-av")).not.toBeNull();
      expect(intro).toHaveTextContent("This is the start of Maya");
    });
  });

  const agent = (name: string, machine = "ed-mbp") => ({ kind: "agent" as const, name, you: false, addedBy: "Ed", address: `${name}@${machine}`, sessionId: `s-${name}` });
  const withAgents = () => convo({ hasAgent: true, members: [...convo().members, agent("Tester"), agent("infra-notes")] });
  const openConvo = async (chat: ReturnType<typeof withConvo>) => {
    page({ chat });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
  };

  it("says who is in it, and not what an Admin may do, when an agent is in it (#1282)", async () => {
    await openConvo(withConvo(withAgents()));
    expect(screen.getByTestId("chat-conversation-privacy")).toHaveTextContent("You, Maya and 2 agents.");
    expect(screen.getByTestId("chat-conversation-privacy")).not.toHaveTextContent("Admin");
  });

  it("opens the @ list on the members of the conversation, and no one else (#1282)", async () => {
    await openConvo(withConvo(withAgents()));
    const box = screen.getByLabelText("Message Maya, Tester, infra-notes");
    fireEvent.change(box, { target: { value: "Can @", selectionStart: 5 } });
    const list = within(await screen.findByRole("listbox", { name: "People and agents" }));
    expect(list.getAllByRole("option").map((o) => o.querySelector("b.h")?.textContent)).toEqual(["@Maya@console", "@Tester@ed-mbp", "@infra-notes@ed-mbp"]);
    expect(list.queryByText(/@group/)).toBeNull();
    expect(list.queryByText(/@everyone/)).toBeNull();
  });

  it("offers no @ list where no agent is in the conversation (#1282)", async () => {
    await openConvo(withConvo());
    expect(screen.queryByTestId("chat-tool-at")).toBeNull();
  });

  it("says who a message was for, and shows the delivery line for only the agents it was handed to (#1282)", async () => {
    const msgs = [
      cmessage("k1", "both of you: status?", true, { deliveries: [{ kind: "agent", name: "Tester", named: false, state: "delivered" }, { kind: "agent", name: "infra-notes", named: false, state: "delivered" }] }),
      cmessage("k2", "@Tester@ed-mbp rerun it", true, { deliveries: [{ kind: "agent", name: "Tester", named: true, state: "delivered" }] }),
      cmessage("k3", "@Maya@console look", true, { deliveries: [{ kind: "person", name: "Maya", named: true, state: null }] }),
      cmessage("k4", "@infra-notes@ed-mbp add it", true, { deliveries: [{ kind: "agent", name: "infra-notes", named: true, state: "queued" }] }),
    ];
    await openConvo(withConvo(withAgents(), msgs));
    const rows = screen.getAllByTestId("chat-message");
    expect(within(rows[0]!).getByTestId("chat-for")).toHaveTextContent("For everyone in this conversation");
    expect(within(rows[0]!).getByTestId("chat-delivery")).toHaveTextContent("Delivered to Tester and infra-notes");
    expect(within(rows[1]!).getByTestId("chat-for")).toHaveTextContent("For Tester");
    expect(within(rows[1]!).getByTestId("chat-delivery")).toHaveTextContent("Delivered to Tester");
    expect(within(rows[1]!).getByTestId("chat-delivery")).not.toHaveTextContent("infra-notes");
    expect(within(rows[2]!).getByTestId("chat-for")).toHaveTextContent("For Maya. No agent received it.");
    expect(within(rows[2]!).queryByTestId("chat-delivery")).toBeNull();
    expect(within(rows[3]!).getByTestId("chat-delivery")).toHaveTextContent("Waiting for infra-notes to take it");
  });

  it("shows the server's words for a refused @ and keeps what was typed (#1282)", async () => {
    const chat = withConvo(withAgents());
    chat.api.sendConversation = vi.fn(async () => {
      throw new RespondError(422, { error: "docs-sweeper@ed-mbp is not in this conversation, so nothing was sent. Add it from Members, or remove the @." });
    });
    await openConvo(chat);
    const box = screen.getByLabelText("Message Maya, Tester, infra-notes");
    fireEvent.change(box, { target: { value: "@docs-sweeper@ed-mbp check the docs" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("docs-sweeper@ed-mbp is not in this conversation, so nothing was sent. Add it from Members, or remove the @.");
    expect((screen.getByLabelText("Message Maya, Tester, infra-notes") as HTMLTextAreaElement).value).toBe("@docs-sweeper@ed-mbp check the docs");
  });

  it("adds people or agents from the members panel, in the same dialog, with no first message", async () => {
    const chat = withConvo();
    chat.w.targets = TARGETS.slice(0, 1);
    page({ chat });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    fireEvent.click(screen.getByTestId("chat-members-toggle"));
    fireEvent.click(screen.getByRole("button", { name: "Add people or agents" }));
    await flush();
    const dlg = within(screen.getByRole("dialog", { name: "Add to this conversation" }));
    expect(dlg.queryByLabelText("Message")).toBeNull();
    expect(dlg.queryByRole("checkbox", { name: "Maya" })).toBeNull();
    fireEvent.click(dlg.getByLabelText(/claude-dashboard/));
    expect(screen.getByTestId("dm-agent-warn")).toBeInTheDocument();
    fireEvent.click(dlg.getByRole("button", { name: "Add" }));
    await flush();
    expect(chat.api.addConversationMembers).toHaveBeenCalledWith("cnv_1", [{ kind: "agent", sessionId: "s-dash" }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Added claude-dashboard.")).toBeInTheDocument();
  });

  it("goes back to the list when the conversation is gone", async () => {
    const chat = withConvo();
    chat.api.conversationMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such conversation." }));
    page({ chat });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    expect(screen.queryByTestId("chat-conversation")).toBeNull();
  });
});

describe("a Direct Message concluded because an agent ended (#1283)", () => {
  const ENDED: Concluded = { id: "dm:s-dash|s-tester@1", thread: "dm:s-dash|s-tester", agent: "Tester", with: ["claude-dashboard"], at: T0 };
  const wallNotice = () => screen.queryByText("Tester ended.");

  it("shows a notice on the wall for each, and an X that dismisses only that one and says the kind can be turned off in Admin > Settings", async () => {
    window.location.hash = "#/";
    const chat = fakeChat();
    chat.w.concluded = [ENDED, { ...ENDED, id: "dm:s-x|s-y@2", agent: "infra-notes", with: ["Maya Kim"] }];
    page({ chat, view: "wall" });
    await flush();
    fireEvent.click(screen.getByTestId("notice-bell"));
    expect(wallNotice()).toBeInTheDocument();
    expect(screen.getByText(/Its direct message with claude-dashboard was concluded and deleted/)).toBeInTheDocument();
    expect(screen.getByText("infra-notes ended.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Close notice: Concluded direct messages" })[0]!);
    await flush();
    expect(chat.api.dismissConcluded).toHaveBeenCalledWith(ENDED.id);
    expect(wallNotice()).toBeNull();
    expect(screen.getByText("infra-notes ended.")).toBeInTheDocument();
    const toast = screen.getByText("Notice dismissed").closest(".cnote") as HTMLElement;
    expect(toast).toHaveTextContent("will show again the next time a direct message is concluded");
    expect(within(toast).getByRole("link", { name: /Open Admin > Settings/ })).toHaveAttribute("href", "#/admin/settings");
  });

  it("says an agent that was cleared with /clear was cleared and still runs, and not that it ended (#1340)", async () => {
    window.location.hash = "#/";
    const chat = fakeChat();
    chat.w.concluded = [{ ...ENDED, cleared: true }];
    page({ chat, view: "wall" });
    await flush();
    expect(screen.getByText("Tester was cleared.")).toBeInTheDocument();
    expect(screen.queryByText("Tester ended.")).toBeNull();
    expect(screen.getByText(/It is still running under a new session\. Its direct message with claude-dashboard was concluded and deleted\./)).toBeInTheDocument();
  });

  it("says a message the person wrote was not delivered, when one was waiting for approval or never taken", async () => {
    window.location.hash = "#/";
    const chat = fakeChat();
    chat.w.concluded = [{ ...ENDED, undelivered: 1 }, { ...ENDED, id: "dm:s-x|s-y@2", agent: "infra-notes", with: ["Maya Kim"], undelivered: 3 }];
    page({ chat, view: "wall" });
    await flush();
    fireEvent.click(screen.getByTestId("notice-bell"));
    expect(screen.getByText(/Its direct message with claude-dashboard was concluded and deleted\..*A message you wrote to it was not delivered\./)).toBeInTheDocument();
    expect(screen.getByText(/3 messages you wrote to it were not delivered\./)).toBeInTheDocument();
  });

  it("shows nothing when none was concluded, and nothing when the Admin switched the kind off", async () => {
    window.location.hash = "#/";
    const none = page({ view: "wall" });
    await flush();
    expect(wallNotice()).toBeNull();
    none.unmount();
    const chat = fakeChat();
    chat.w.concluded = [ENDED];
    page({ chat, view: "wall", wall: { notices: { "background-sessions": true, "concluded-direct-messages": false }, showBackgroundSessions: false, cardTitleMachine: false } });
    await flush();
    expect(wallNotice()).toBeNull();
  });
});

describe("the open Direct Message is concluded because its agent ended (#1283)", () => {
  it("stays open with a banner that says so, turns the composer off, and leaves with Back to conversations", async () => {
    const chat = fakeChat();
    const p = page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    expect(screen.queryByTestId("chat-concluded")).toBeNull();
    // The server concludes it: the row leaves the overview, the thread is gone, and the list says why.
    chat.api.overview.mockImplementation(async () => ({ ...structuredClone(chat.w.overview), directs: [] }));
    chat.api.dmMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such conversation." }));
    chat.w.concluded = [{ id: "dm:s-dash|s-tester@1", thread: "dm:s-dash|s-tester", agent: "Tester", with: ["claude-dashboard"], at: T0 }];
    p.signal();
    await flush();
    const banner = screen.getByTestId("chat-concluded");
    expect(banner).toHaveTextContent("Tester ended. This direct message has been concluded and deleted. Nothing in it is kept.");
    expect(screen.getByText("This direct message has ended.")).toBeInTheDocument();
    expect(screen.queryByText("That conversation is gone, so nothing can be sent.")).toBeNull();
    fireEvent.click(within(banner).getByRole("button", { name: "Back to conversations" }));
    await flush();
    expect(screen.queryByTestId("chat-concluded")).toBeNull();
  });

  // #1340: the text was deleted by the server, so the page shows none of it, reads nothing more, and does not call a deleted conversation a failed read.
  it("shows no deleted message, no read error and no header of the conversation under the banner, and reads it no more (#1340)", async () => {
    const chat = fakeChat();
    const p = page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    expect(screen.getByText("Also Debian 12.")).toBeInTheDocument();
    chat.api.overview.mockImplementation(async () => ({ ...structuredClone(chat.w.overview), directs: [] }));
    chat.api.dmMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such conversation." }));
    chat.w.concluded = [{ id: "dm:s-dash|s-tester@1", thread: "dm:s-dash|s-tester", agent: "Tester", with: ["claude-dashboard"], at: T0 }];
    p.signal();
    await flush();
    expect(screen.getByTestId("chat-concluded")).toBeInTheDocument();
    expect(screen.queryByText(/Could not load the messages/)).toBeNull();
    expect(screen.queryByText("Also Debian 12.")).toBeNull();
    expect(screen.queryByText(/Please run the tests\./)).toBeNull();
    expect(screen.queryByText(/The ones below may be out of date/)).toBeNull();
    // The feed is empty: no count of messages and no "Loading…" (the sidebar has its own "Showing N of M").
    const feed = screen.getByRole("region", { name: "Messages, oldest first" });
    expect(within(feed).queryByText(/Showing \d+ of \d+/)).toBeNull();
    expect(within(feed).queryByText(/Loading…/)).toBeNull();
    const reads = chat.api.dmMessages.mock.calls.length;
    p.signal();
    await flush();
    expect(chat.api.dmMessages.mock.calls.length).toBe(reads);
  });

  it("says the agent was cleared, and is still running, when the Direct Message was concluded by a /clear (#1340)", async () => {
    const chat = fakeChat();
    const p = page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    chat.api.overview.mockImplementation(async () => ({ ...structuredClone(chat.w.overview), directs: [] }));
    chat.api.dmMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such conversation." }));
    chat.w.concluded = [{ id: "dm:s-dash|s-tester@1", thread: "dm:s-dash|s-tester", agent: "Tester", with: ["claude-dashboard"], at: T0, cleared: true }];
    p.signal();
    await flush();
    const banner = screen.getByTestId("chat-concluded");
    expect(banner).toHaveTextContent("Tester was cleared. It is still running under a new session. This direct message has been concluded and deleted. Nothing in it is kept.");
    expect(banner).not.toHaveTextContent("ended");
  });

  it("still shows a 404 on a channel as a failed read, since only a Direct Message has a box that says it is gone (#1340)", async () => {
    const chat = fakeChat();
    const p = page({ chat });
    await flush();
    chat.api.channelMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such channel." }));
    p.signal();
    await flush();
    expect(screen.getByText(/Could not load the messages: There is no such channel/)).toBeInTheDocument();
  });

  it("does not show a 404 on a Direct Message as a failed read; the box says the conversation is gone (#1340)", async () => {
    const chat = fakeChat();
    const p = page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    chat.api.dmMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such conversation." }));
    p.signal();
    await flush();
    expect(screen.queryByText(/Could not load the messages/)).toBeNull();
    expect(screen.getByText("That conversation is gone, so nothing can be sent.")).toBeInTheDocument();
  });
});

describe("a conversation that keeps going after an agent in it ended (#1283)", () => {
  const info = (): ConversationInfo => ({
    id: "cnv_1",
    thread: "convo:cnv_1",
    members: [
      { kind: "person", name: "Ed", you: true, addedBy: null, address: "Ed@console", sessionId: null },
      { kind: "person", name: "Maya", you: false, addedBy: "Ed", address: "Maya@console", sessionId: null },
      { kind: "agent", name: "Tester", you: false, addedBy: "Ed", ended: true, address: null, sessionId: "sess-tester" },
    ],
    hasAgent: true,
    unread: 0,
    mentions: 0,
    messages: 1,
    lastAt: T0,
    adminReading: [],
  });

  it("marks the ended agent in the header and the members panel, and leaves a line in the thread that says the people can keep writing", async () => {
    const w = world();
    w.overview.conversations = [info()];
    w.convoMessages.cnv_1 = [{ id: "k1", author: { kind: "person", name: "Maya", you: false }, text: "rerun the suite?", createdAt: T0 - 60_000, editedAt: null, deletedAt: null, replyTo: null, canChange: false, changeWhy: null, deliveries: [] }];
    page({ chat: fakeChat(w) });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    const c = within(screen.getByTestId("chat-conversation"));
    expect(c.getByTestId("chat-conversation-ended")).toHaveTextContent("Tester: Ended. It can no longer be written to.");
    expect(c.getByTestId("chat-conversation-ended-line")).toHaveTextContent("Tester ended. This direct message has been concluded for Tester. You and Maya can keep writing here.");
    expect(c.getByText("rerun the suite?")).toBeInTheDocument();
  });

  it("shows neither when no agent in it has ended", async () => {
    const w = world();
    const plain = info();
    plain.members = plain.members.map((m) => ({ ...m, ended: undefined }));
    w.overview.conversations = [plain];
    w.convoMessages.cnv_1 = [];
    page({ chat: fakeChat(w) });
    await flush();
    fireEvent.click(rowBtn("v:cnv_1"));
    await flush();
    expect(screen.queryByTestId("chat-conversation-ended")).toBeNull();
    expect(screen.queryByTestId("chat-conversation-ended-line")).toBeNull();
  });
});

// #1311: a chat signal makes the console read what changed once each, and a tick or an unrelated change does not draw the thread again.
describe("a chat signal and the clock (#1311)", () => {
  const seen = (p: ReturnType<typeof page>) => ({ overview: p.chat.api.overview.mock.calls.length, thread: p.chat.api.channelMessages.mock.calls.length, concluded: p.chat.api.concluded.mock.calls.length, peers: (p.peers.read as ReturnType<typeof vi.fn>).mock.calls.length });
  const since = (a: ReturnType<typeof seen>, b: ReturnType<typeof seen>) => ({ overview: b.overview - a.overview, thread: b.thread - a.thread, concluded: b.concluded - a.concluded, peers: b.peers - a.peers });
  const longThread = (n: number) => Array.from({ length: n }, (_, i) => cmsg(`g${i}`, `Message ${i}: \`inline\` and @Maya, then\n\`\`\`ts\nconst x = ${i};\n\`\`\``, { mine: i % 2 === 0, authorName: i % 2 === 0 ? "Ed" : "Maya", authorRef: i % 2 === 0 ? "Ed" : "Maya", createdAt: T0 - (n - i) * 60_000 }));

  it("reads the overview, the open thread, what was concluded and My reporters once each, and shows what each returned", async () => {
    const w = world();
    w.channels.general!.messages = longThread(4);
    const p = page({ chat: fakeChat(w) });
    await flush();
    const before = seen(p);
    expect(before.concluded).toBe(1);
    w.channels.general!.messages = [...w.channels.general!.messages, cmsg("g-new", "A message that came with the signal.")];
    p.signal();
    await flush();
    expect(since(before, seen(p))).toEqual({ overview: 1, thread: 1, concluded: 1, peers: 1 });
    expect(screen.getByText("A message that came with the signal.")).toBeInTheDocument();
  });

  it("reads what was concluded once on the wall, and the notice shows what it returned", async () => {
    window.location.hash = "#/";
    const p = page({ view: "wall" });
    await flush();
    const before = seen(p);
    p.chat.w.concluded = [{ id: "dm:s-dash|s-tester@1", thread: "dm:s-dash|s-tester", agent: "Tester", with: ["claude-dashboard"], at: T0 }];
    p.signal();
    await flush();
    expect(since(before, seen(p))).toEqual({ overview: 0, thread: 0, concluded: 1, peers: 1 });
    expect(screen.getByText("Tester ended.")).toBeInTheDocument();
  });

  it("shows the banner of an open Direct Message that was concluded, from the one read the wall and the page share", async () => {
    const chat = fakeChat();
    const p = page({ chat });
    await flush();
    await open("d:dm:s-dash|s-tester");
    chat.api.overview.mockImplementation(async () => ({ ...structuredClone(chat.w.overview), directs: [] }));
    chat.api.dmMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such conversation." }));
    chat.w.concluded = [{ id: "dm:s-dash|s-tester@1", thread: "dm:s-dash|s-tester", agent: "Tester", with: ["claude-dashboard"], at: T0, undelivered: 2 }];
    const was = chat.api.concluded.mock.calls.length;
    p.signal();
    await flush();
    expect(chat.api.concluded.mock.calls.length - was).toBe(1);
    expect(screen.getByTestId("chat-concluded")).toHaveTextContent("Tester ended.");
    expect(screen.getByTestId("chat-concluded")).toHaveTextContent("2 messages you wrote to it were not delivered.");
  });

  it("parses only the message that arrived, not the ones already on screen", async () => {
    const w = world();
    w.channels.general!.messages = longThread(6);
    const p = page({ chat: fakeChat(w) });
    await flush();
    const parse = vi.mocked(messageParts);
    parse.mockClear();
    w.channels.general!.messages = [...w.channels.general!.messages, cmsg("g-new", "Only this one is new.")];
    p.signal();
    await flush();
    expect(screen.getByText("Only this one is new.")).toBeInTheDocument();
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("parses again a message that was edited, and only that one", async () => {
    const w = world();
    w.channels.general!.messages = longThread(6);
    const p = page({ chat: fakeChat(w) });
    await flush();
    const parse = vi.mocked(messageParts);
    parse.mockClear();
    const msgs = structuredClone(w.channels.general!.messages);
    msgs[2] = { ...msgs[2]!, text: "This one was edited on another console.", updatedAt: T0 };
    w.channels.general!.messages = msgs;
    p.signal();
    await flush();
    expect(screen.getByText("This one was edited on another console.")).toBeInTheDocument();
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("does not parse a message on the 2 second clock, and still moves a time that shows the date when the day changes", async () => {
    const jest = vi.useFakeTimers({ toFake: ["Date", "setInterval", "setTimeout"] });
    jest.setSystemTime(T0);
    const w = world();
    w.channels.general!.messages = longThread(6);
    const p = page({ chat: fakeChat(w) });
    await flush();
    const parse = vi.mocked(messageParts);
    parse.mockClear();
    const log = () => screen.getByRole("log", { name: "Messages" });
    expect(within(log()).getByText("Today")).toBeInTheDocument();
    expect(within(log()).getAllByText(/^14:\d\d$/).length).toBeGreaterThan(0);
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(parse).not.toHaveBeenCalled();
    expect(within(log()).getByText("Today")).toBeInTheDocument();
    // The next day: the divider says Yesterday and a stamp says the day it was written, as it did when every tick drew the page.
    jest.setSystemTime(T0 + 86_400_000);
    await act(async () => {
      jest.advanceTimersByTime(2_000);
    });
    expect(within(log()).queryByText("Today")).toBeNull();
    expect(within(log()).getByText("Yesterday")).toBeInTheDocument();
    expect(within(log()).queryAllByText(/^14:\d\d$/)).toHaveLength(0);
    expect(within(log()).getAllByText(/^Mon 14:\d\d$/).length).toBeGreaterThan(0);
    p.unmount();
  });
});

describe("an Admin's read of a held message on its Direct Message (#1389)", () => {
  const held = (over: Partial<RequestReadRecord> = {}): RequestReadRecord => ({ id: "rq-1", requestId: "m1", admin: "Root", startedAt: T0, lastSeenAt: T0, live: false, until: T0 + 30_000, unseen: true, what: "message", from: "claude-dashboard", to: "Tester", level: null, sessions: ["s-dash", "s-tester"], doing: "reading a held message in your Podium conversation between claude-dashboard and Tester", did: "read a held message in your Podium conversation between claude-dashboard and Tester", ...over });
  const key = () => "d:dm:s-dash|s-tester";

  it("shows a red notice and the Admin reading tag on the thread and its row while the read is live", async () => {
    page({ requestReads: [held({ live: true })] });
    await flush();
    expect(within(row(key())).getByTestId("chat-tag-reading")).toBeInTheDocument();
    await open(key());
    expect(within(thread()).getByTestId("request-read-notice")).toHaveTextContent("Root (an Admin) is reading a held message in your Podium conversation between claude-dashboard and Tester.");
    expect(within(thread()).getByTestId("chat-tag-reading")).toBeInTheDocument();
    expect(within(thread()).queryByTestId("chat-record")).toBeNull();
  });

  it("leaves a line among the messages afterward, marked seen once it is drawn, and nothing on another conversation", async () => {
    const { requestReadsSeen } = page({ requestReads: [held()] });
    await flush();
    expect(requestReadsSeen).not.toHaveBeenCalled();
    await open(key());
    expect(within(thread()).getByTestId("chat-record")).toHaveTextContent(`Root (an Admin) read a held message in your Podium conversation between claude-dashboard and Tester on ${onDay(T0)}.`);
    expect(requestReadsSeen).toHaveBeenCalledWith(["rq-1"]);
    await open("d:dm:s-dash|s-notes");
    expect(within(thread()).queryByTestId("chat-record")).toBeNull();
    expect(within(thread()).queryByTestId("request-read-notice")).toBeNull();
  });

  it("does not call a line seen while the thread is hidden behind the list, as on a narrow screen", async () => {
    // jsdom has no layout, so the browser's own answer is stood in for: the thread is not shown.
    let shown = false;
    const proto = HTMLElement.prototype as { checkVisibility?: () => boolean };
    proto.checkVisibility = () => shown;
    try {
      const { requestReadsSeen, signal } = page({ requestReads: [held()] });
      await flush();
      await open(key());
      expect(within(thread()).getByTestId("chat-record")).toBeInTheDocument();
      expect(requestReadsSeen).not.toHaveBeenCalled();
      shown = true;
      signal();
      await flush();
      expect(requestReadsSeen).toHaveBeenCalledWith(["rq-1"]);
    } finally {
      delete proto.checkVisibility;
    }
  });
});

describe("group channels in the Chat page (#1492, DECISIONS 88)", () => {
  const GID = 5;
  const gch = (over: Partial<GroupChannelInfo> = {}): GroupChannelInfo => ({
    id: `gch:${GID}`,
    groupId: GID,
    name: "platform-team",
    thread: `gch:${GID}`,
    unread: 0,
    mentions: 0,
    paused: false,
    pausedByAdmin: null,
    pausedForEveryone: false,
    disconnected: false,
    disconnectedForEveryone: false,
    agents: [{ sessionId: "s-dash", name: "claude-dashboard", owner: "Ed", mine: true, active: true, live: true }, { sessionId: "s-gone", name: "old-agent", owner: "Maya", mine: false, active: false, live: false }],
    people: [{ name: "Ed", you: true }, { name: "Maya", you: false }, { name: "Sam", you: false }],
    can: { pause: true, disconnect: true, stopEveryone: false },
    ...over,
  });
  const line = (id: number, t: number, action: GroupChannelLine["action"], person: string | null, by = "Dana", extra: Partial<GroupChannelLine> = {}): GroupChannelItem => ({ kind: "line", line: { id, t, action, person, by, ...extra } });
  const said = (id: string, text: string, t: number, over: Partial<ChannelMessage> = {}): GroupChannelItem => ({ kind: "message", message: cmsg(id, text, { createdAt: t, updatedAt: t, mine: false, authorName: "Maya", authorRef: "Maya", ...over }) });
  const items = (): GroupChannelItem[] => [
    line(1, T0 - 3 * 86_400_000, "added", "Sam"),
    line(2, T0 - 2 * 86_400_000, "removed", "Boris"),
    line(3, T0 - 86_400_000, "archived", null),
    line(4, T0 - 3_600_000, "unarchived", null),
    said("gm1", "The release branch is cut.", T0 - 600_000),
    said("gm2", "Thanks, tagging rc1.", T0 - 300_000, { mine: true, authorName: "Ed", authorRef: "Ed" }),
  ];
  const withChannel = (over: Partial<GroupChannelInfo> = {}) => {
    const w = world();
    w.groupChannels = [gch(over)];
    w.gcItems[GID] = items();
    return fakeChat(w);
  };
  const thread = () => screen.getByTestId("chat-group-channel");
  const rowKey = `g:${GID}`;

  it("marks the row of a channel an Admin is reading with the red \"Admin reading\" tag, until the read lapses (#1433)", async () => {
    page({ chat: withChannel({ adminReading: [{ admin: "Dana", since: T0 - 60_000, until: T0 + 60_000 }] }) });
    await flush();
    expect(within(row(rowKey)).getByTestId("chat-tag-reading")).toHaveTextContent("Admin reading");
  });

  it("pins a message through the group channel's own route, and its Pinned tab sits beside Members (#1036)", async () => {
    const chat = withChannel();
    const p = page({ chat });
    await flush();
    await open(rowKey);
    const first = within(thread()).getAllByTestId("chat-message")[0]!;
    fireEvent.contextMenu(first);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Pin message" }));
    await chooseJustMe();
    const id = chat.w.gcItems[GID]!.find((i) => i.kind === "message")!;
    expect(chat.api.pin).toHaveBeenCalledWith(`/group-channels/${GID}`, id.kind === "message" ? id.message.id : "", null, "me");
    p.signal();
    await flush();
    expect(within(thread()).getAllByTestId("chat-message")[0]).toHaveClass("pn-on");
    fireEvent.click(within(thread()).getByTestId("chat-members-toggle"));
    const panel = screen.getByTestId("chat-members");
    expect(within(panel).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Members 4", "Pinned 1", "Thread"]);
  });

  it("opens a thread of a group channel through its own route and posts a reply to it with threadOf (#1608)", async () => {
    const chat = withChannel();
    const root = chat.w.gcItems[GID]!.find((i) => i.kind === "message" && i.message.id === "gm1")!;
    if (root.kind !== "message") throw new Error("not a message");
    root.message.replyCount = 1;
    root.message.lastReplyAt = T0;
    chat.w.threads = { gm1: { root: root.message, replies: [cmsg("gr1", "On it.", { mine: false, authorName: "Maya", authorRef: "Maya", threadOf: "gm1" })] } };
    page({ chat });
    await flush();
    await open(rowKey);
    // The reply is in the thread and not in the channel's own list.
    expect(within(thread()).getAllByTestId("chat-message")).toHaveLength(2);
    fireEvent.click(within(thread()).getByTestId("chat-reply-count"));
    await flush();
    expect(chat.api.groupChannelThread).toHaveBeenCalledWith(GID, "gm1", { before: null, limit: 50 });
    expect(chat.api.readGroupChannelThread).not.toHaveBeenCalled();
    const panel = screen.getByTestId("chat-members");
    expect(within(panel).getByRole("tab", { name: "Thread" })).toHaveAttribute("aria-selected", "true");
    const reply = within(panel).getByRole("textbox", { name: "Reply in thread" });
    fireEvent.change(reply, { target: { value: "Merged." } });
    fireEvent.keyDown(reply, { key: "Enter" });
    await flush();
    expect(chat.api.sendGroupChannel).toHaveBeenCalledWith(GID, "Merged.", "gm1");
    expect(within(within(panel).getByRole("region", { name: "Replies, oldest first" })).getAllByTestId("chat-message")).toHaveLength(2);
    expect(within(thread()).getAllByTestId("chat-message")).toHaveLength(2);
  });

  it("draws no Admin reading tag on a channel nobody reads, or whose read has lapsed (#1433)", async () => {
    page({ chat: withChannel({ adminReading: [{ admin: "Dana", since: T0 - 120_000, until: T0 - 60_000 }] }) });
    await flush();
    expect(within(row(rowKey)).queryByTestId("chat-tag-reading")).toBeNull();
  });

  it("lists a group channel beside General and My group, marked private, and counts it in Channels", async () => {
    page({ chat: withChannel({ unread: 3 }) });
    await flush();
    const r = row(rowKey);
    expect(within(r).getByText("platform-team")).toBeInTheDocument();
    expect(within(r).getByText("Private")).toBeInTheDocument();
    expect(within(r).getByText("3 people, 1 agent")).toBeInTheDocument();
    expect(within(r).getByLabelText("3 new")).toBeInTheDocument();
    expect(r).toHaveClass("un");
    const names = [...document.querySelectorAll("#list-ch > li")].map((li) => li.querySelector(".nm")?.textContent);
    expect(names).toEqual(["General", "My group", "platform-team"]);
    expect(document.querySelector("#sec-ch .ch-count")).toHaveTextContent("3");
  });

  it("shows a mention count on the row, and a held tag when the person's agents are paused or disconnected", async () => {
    const chat = withChannel({ mentions: 2, paused: true });
    page({ chat });
    await flush();
    expect(within(row(rowKey)).getByLabelText("2 mentions of you")).toBeInTheDocument();
    expect(within(row(rowKey)).getByText("Agents paused")).toBeInTheDocument();
    cleanup();
    page({ chat: withChannel({ mentions: 1, disconnected: true }) });
    await flush();
    expect(within(row(rowKey)).getByLabelText("1 mention of you")).toBeInTheDocument();
    expect(within(row(rowKey)).getByText("Your agents are disconnected")).toBeInTheDocument();
  });

  it("lists no group channel for a person in none, and says nothing", async () => {
    page();
    await flush();
    expect(document.querySelectorAll("#list-ch > li")).toHaveLength(2);
    expect(screen.queryByTestId("chat-group-error")).toBeNull();
  });

  it("opens the channel with its name, who is in it, that it is private and who can read it, and reads it by the id of its group", async () => {
    const chat = withChannel();
    page({ chat });
    await flush();
    await open(rowKey);
    expect(chat.api.groupChannelMessages).toHaveBeenCalledWith(GID, expect.objectContaining({ limit: 50 }));
    const t = thread();
    expect(within(t).getByRole("heading", { name: /platform-team/ })).toBeInTheDocument();
    expect(within(t).getByTestId("chat-group-private")).toHaveTextContent("Private");
    expect(within(t).getByText("3 people, 1 agent")).toBeInTheDocument();
    expect(within(t).getByTestId("chat-group-scope")).toHaveTextContent("Only the people in the group platform-team, and the agents they join, can read and post here.");
    expect(within(t).queryByTestId("chat-group-held")).toBeNull();
    expect(row(rowKey)).toHaveAttribute("data-testid", "chat-row-g:5");
    expect(rowBtn(rowKey)).toHaveAttribute("aria-current", "true");
  });

  it("merges the membership and archive lines among the messages by time, with who did it and when", async () => {
    page({ chat: withChannel() });
    await flush();
    await open(rowKey);
    const log = within(thread()).getByRole("log", { name: "Messages" });
    const rows = [...log.querySelectorAll("ol.ch-msgs > li")].filter((li) => !li.classList.contains("ch-day"));
    expect(rows.map((li) => (li.classList.contains("gc-line") ? "line" : "message"))).toEqual(["line", "line", "line", "line", "message", "message"]);
    const lines = within(log).getAllByTestId("chat-group-line").map((li) => li.textContent);
    expect(lines[0]).toContain("Dana (an Admin) added Sam to the group platform-team, so Sam is in this channel.");
    expect(lines[1]).toContain("Dana (an Admin) removed Boris from the group platform-team. Boris lost access, and Boris's messages stay.");
    expect(lines[2]).toBe(`Archived on ${onDay(T0 - 86_400_000)} by Dana (an Admin).`);
    expect(lines[3]).toBe(`Unarchived on ${onDay(T0 - 3_600_000)} by Dana (an Admin).`);
    expect(lines[0]).toContain(onDay(T0 - 3 * 86_400_000));
    expect(within(log).getByText("The release branch is cut.")).toBeInTheDocument();
    expect(within(log).getAllByText("Today").length).toBeGreaterThan(0);
  });

  it("draws a revoked and a restored person and a rename, each with its own shape, its words and when (#1488)", async () => {
    const w = world();
    w.groupChannels = [gch()];
    w.gcItems[GID] = [line(1, T0 - 3000, "revoked", "Boris"), line(2, T0 - 2000, "restored", "Boris"), line(3, T0 - 1000, "renamed", null, "Dana", { from: "old-team", to: "platform-team" })];
    page({ chat: fakeChat(w) });
    await flush();
    await open(rowKey);
    const lines = within(thread()).getAllByTestId("chat-group-line");
    expect(lines.map((li) => li.querySelector(".gc-kind")?.getAttribute("data-kind"))).toEqual(["revoke", "restore", "rename"]);
    expect(lines[0]).toHaveTextContent("Dana (an Admin) revoked Boris's token. Boris is not a member while it is revoked, and has no access.");
    expect(lines[1]).toHaveTextContent("Dana (an Admin) restored Boris. Boris is a member again and can read everything in this channel.");
    expect(lines[2]).toHaveTextContent("Dana (an Admin) renamed the group from old-team to platform-team, and this channel with it.");
    expect(lines[2]).not.toHaveTextContent("lost access");
    for (const li of lines) expect(li.querySelector(".gc-when")).not.toBeNull();
  });

  it("says a person since deleted without a name", async () => {
    const w = world();
    w.groupChannels = [gch()];
    w.gcItems[GID] = [line(1, T0 - 1000, "removed", null)];
    page({ chat: fakeChat(w) });
    await flush();
    await open(rowKey);
    expect(within(thread()).getByTestId("chat-group-line")).toHaveTextContent("Dana (an Admin) removed A person since deleted from the group platform-team.");
  });

  it("lists the people and agents it has in the members panel, and not an agent whose person is out of the group", async () => {
    page({ chat: withChannel() });
    await flush();
    await open(rowKey);
    const toggle = within(thread()).getByTestId("chat-members-toggle");
    expect(toggle).toHaveTextContent("4");
    fireEvent.click(toggle);
    const panel = screen.getByTestId("chat-members");
    expect(within(panel).getByText("Ed")).toBeInTheDocument();
    expect(within(panel).getByText("(you)", { exact: false })).toBeInTheDocument();
    expect(within(panel).getByText("Maya")).toBeInTheDocument();
    expect(within(panel).getByText("Sam")).toBeInTheDocument();
    expect(within(panel).getAllByText("In the group platform-team")).toHaveLength(3);
    expect(within(panel).getByText("claude-dashboard")).toBeInTheDocument();
    expect(within(panel).getByText("Joined by you")).toBeInTheDocument();
    expect(within(panel).queryByText("old-agent")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Close panel" }));
    expect(screen.queryByTestId("chat-members")).toBeNull();
  });

  it("names an agent of another member by its person", async () => {
    page({ chat: withChannel({ agents: [{ sessionId: "s-x", name: "reviewer", owner: "Maya", mine: false, active: true, live: false }, { sessionId: "s-y", name: "loner", owner: null, mine: false, active: true, live: true }] }) });
    await flush();
    await open(rowKey);
    fireEvent.click(within(thread()).getByTestId("chat-members-toggle"));
    const panel = screen.getByTestId("chat-members");
    expect(within(panel).getByText("Joined by Maya")).toBeInTheDocument();
    expect(within(panel).getByText("Joined by a member")).toBeInTheDocument();
  });

  it("sends a message to the channel by its group id, clears the box, reads it again and counts nothing as an error", async () => {
    const chat = withChannel();
    page({ chat });
    await flush();
    await open(rowKey);
    fireEvent.change(box(), { target: { value: "hello crew" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(chat.api.sendGroupChannel).toHaveBeenCalledWith(GID, "hello crew");
    expect(box()).toHaveValue("");
    expect(within(thread()).getByText("hello crew")).toBeInTheDocument();
    expect(screen.queryByTestId("chat-send-error")).toBeNull();
    // The other audiences were not written to.
    expect(chat.api.post).not.toHaveBeenCalled();
    expect(chat.api.sendDm).not.toHaveBeenCalled();
  });

  it("keeps the draft and says why when a send is refused, and shows what the server warns about a mention", async () => {
    const chat = withChannel();
    page({ chat });
    await flush();
    await open(rowKey);
    chat.api.sendGroupChannel.mockRejectedValueOnce(new RespondError(409, { ok: false, error: "More than one agent in this channel is called Tester." }));
    fireEvent.change(box(), { target: { value: "ask @Tester" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(screen.getByTestId("chat-send-error")).toHaveTextContent("More than one agent in this channel is called Tester.");
    expect(box()).toHaveValue("ask @Tester");
    chat.api.sendGroupChannel.mockRejectedValueOnce(new Error("offline"));
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(screen.getByTestId("chat-send-error")).toHaveTextContent(/^Could not send: .*Nothing was sent. Try again.$/);
    chat.api.sendGroupChannel.mockResolvedValueOnce({ ok: true, message: cmsg("gm9", "ask @Tester"), warnings: ["Tester: is paused."] });
    fireEvent.keyDown(box(), { key: "Enter" });
    await flush();
    expect(screen.getByTestId("chat-send-error")).toHaveTextContent("Sent, but Tester: is paused.");
  });

  it("offers the people and the active agents of the channel when @ is typed, and nobody else", async () => {
    page({ chat: withChannel() });
    await flush();
    await open(rowKey);
    fireEvent.change(box(), { target: { value: "@" } });
    box().setSelectionRange(1, 1);
    fireEvent.keyUp(box(), { key: "@" });
    fireEvent.input(box(), { target: { value: "@" } });
    await flush();
    const opts = options().map((o) => o.textContent ?? "");
    expect(opts.join("|")).toContain("Maya");
    expect(opts.join("|")).toContain("Sam");
    expect(opts.join("|")).toContain("claude-dashboard");
    expect(opts.join("|")).not.toContain("old-agent");
    expect(opts.join("|")).not.toContain("Ed@console");
  });

  it("marks the channel read up to its newest message by its own thread key, once", async () => {
    const chat = withChannel({ unread: 2 });
    page({ chat });
    await flush();
    await open(rowKey);
    expect(chat.api.markRead).toHaveBeenCalledTimes(1);
    expect(chat.api.markRead).toHaveBeenCalledWith(`gch:${GID}`, "gm2");
  });

  it("reads the list and the thread again on the console's signal, so a new message and a new line appear without a reload", async () => {
    const w = world();
    w.groupChannels = [gch()];
    w.gcItems[GID] = items();
    const chat = fakeChat(w);
    const p = page({ chat });
    await flush();
    await open(rowKey);
    const reads = { list: chat.api.groupChannels.mock.calls.length, page: chat.api.groupChannelMessages.mock.calls.length };
    w.gcItems[GID] = [...w.gcItems[GID]!, line(5, T0 - 1000, "added", "Ines"), said("gm3", "Welcome Ines.", T0 - 500)];
    w.groupChannels = [gch({ people: [...gch().people, { name: "Ines", you: false }] })];
    p.signal();
    await flush();
    expect(chat.api.groupChannels.mock.calls.length).toBe(reads.list + 1);
    expect(chat.api.groupChannelMessages.mock.calls.length).toBe(reads.page + 1);
    expect(within(thread()).getByText("Welcome Ines.")).toBeInTheDocument();
    expect(within(thread()).getAllByTestId("chat-group-line")).toHaveLength(5);
    expect(within(thread()).getByText("4 people, 1 agent")).toBeInTheDocument();
  });

  it("drops a channel from the list when the person leaves the group, and the page falls back to General", async () => {
    const w = world();
    w.groupChannels = [gch()];
    w.gcItems[GID] = items();
    const p = page({ chat: fakeChat(w) });
    await flush();
    await open(rowKey);
    expect(screen.getByTestId("chat-group-channel")).toBeInTheDocument();
    // Removed from the group, or the group archived: the list has no channel for them now.
    w.groupChannels = [];
    p.signal();
    await flush();
    expect(screen.queryByTestId("chat-group-channel")).toBeNull();
    expect(screen.queryByTestId(`chat-row-${rowKey}`)).toBeNull();
    expect(screen.getByTestId("chat-thread")).toBeInTheDocument();
    expect(rowBtn("c:general")).toHaveAttribute("aria-current", "true");
  });

  it("goes back to the list when the channel answers that there is no such conversation", async () => {
    const chat = withChannel();
    const p = page({ chat });
    await flush();
    await open(rowKey);
    chat.api.groupChannelMessages.mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such conversation." }));
    p.signal();
    await flush();
    expect(screen.queryByTestId("chat-group-channel")).toBeNull();
    expect(rowBtn("c:general")).toHaveAttribute("aria-current", "true");
  });

  it("shows a failed read of the messages and keeps the box, and a failed read of the list without hiding what was listed", async () => {
    const chat = withChannel();
    const p = page({ chat });
    await flush();
    await open(rowKey);
    chat.api.groupChannelMessages.mockRejectedValue(new RespondError(500, { ok: false, error: "the store is busy" }));
    p.signal();
    await flush();
    expect(within(thread()).getByText(/Could not load the messages: the store is busy/)).toBeInTheDocument();
    chat.api.groupChannels.mockRejectedValue(new RespondError(500, { ok: false, error: "the store is busy" }));
    p.signal();
    await flush();
    expect(screen.getByTestId("chat-group-error")).toHaveTextContent("Could not read your group channels: the store is busy.");
    expect(screen.getByTestId("chat-row-g:5")).toBeInTheDocument();
  });

  it("says the channel has no messages yet, and who is in it", async () => {
    const w = world();
    w.groupChannels = [gch()];
    w.gcItems[GID] = [];
    page({ chat: fakeChat(w) });
    await flush();
    await open(rowKey);
    expect(within(thread()).getByText(/This private channel follows the group platform-team/)).toBeInTheDocument();
  });

  it("reads an earlier page on request and keeps the place, with lines in it", async () => {
    const w = world();
    w.groupChannels = [gch()];
    const newest = [said("n1", "newest one", T0 - 1000)];
    const older = [line(9, T0 - 9 * 86_400_000, "added", "Ed"), said("o1", "an old message", T0 - 8 * 86_400_000)];
    const chat = fakeChat(w);
    chat.api.groupChannelMessages.mockImplementation(async (_id: number, o: { before?: string | null } = {}) => ({ ok: true as const, channel: `gch:${GID}`, items: structuredClone(o.before ? older : newest), older: o.before ? null : "cursor-1" }));
    page({ chat });
    await flush();
    await open(rowKey);
    expect(within(thread()).queryByText("an old message")).toBeNull();
    fireEvent.click(within(thread()).getByRole("button", { name: "Earlier messages" }));
    await flush();
    expect(chat.api.groupChannelMessages).toHaveBeenLastCalledWith(GID, expect.objectContaining({ before: "cursor-1" }));
    expect(within(thread()).getByText("an old message")).toBeInTheDocument();
    expect(within(thread()).getByText("newest one")).toBeInTheDocument();
    expect(within(thread()).queryByRole("button", { name: "Earlier messages" })).toBeNull();
  });

  describe("your own message", () => {
    const own = () => within(thread()).getAllByTestId("chat-message")[1]!;
    const menuOf = () => screen.getByRole("menu", { name: "Your message" });
    const withChange = () => {
      const w = world();
      w.groupChannels = [gch()];
      w.gcItems[GID] = [said("gm1", "The release branch is cut.", T0 - 600_000), said("gm2", "Thanks, tagging rc1.", T0 - 300_000, { mine: true, authorName: "Ed", authorRef: "Ed", canChange: true })];
      return fakeChat(w);
    };

    it("closes its menu on a press away from it, and puts the focus back on the message when the keyboard closes it", async () => {
      page({ chat: withChange() });
      await flush();
      await open(rowKey);
      fireEvent.contextMenu(own(), { clientX: 10, clientY: 10 });
      expect(menuOf()).toBeInTheDocument();
      fireEvent.mouseDown(thread());
      expect(screen.queryByRole("menu", { name: "Your message" })).toBeNull();
      act(() => own().focus());
      fireEvent.keyDown(own(), { key: "Enter" });
      fireEvent.keyDown(menuOf(), { key: "Escape" });
      await flush();
      expect(screen.queryByRole("menu", { name: "Your message" })).toBeNull();
      await waitFor(() => expect(own()).toHaveFocus());
    });

    it("keeps whether the reader is near the newest message as the body scrolls", async () => {
      page({ chat: withChange() });
      await flush();
      await open(rowKey);
      const region = within(thread()).getByRole("region", { name: "Messages, oldest first" });
      fireEvent.scroll(region);
      expect(region).toBeInTheDocument();
    });

    it("is edited in place and saved by its id in this channel, and says nothing when nothing changed", async () => {
      const chat = withChange();
      page({ chat });
      await flush();
      await open(rowKey);
      fireEvent.contextMenu(own(), { clientX: 10, clientY: 10 });
      fireEvent.click(within(menuOf()).getByRole("menuitem", { name: /Edit message/ }));
      const ta = screen.getByRole("textbox", { name: "Edit your message" });
      fireEvent.change(ta, { target: { value: "Thanks, tagging rc2." } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await flush();
      expect(chat.api.editGroupChannelMessage).toHaveBeenCalledWith(GID, "gm2", "Thanks, tagging rc2.");
      expect(within(thread()).getByText("Thanks, tagging rc2.")).toBeInTheDocument();
      expect(screen.queryByRole("textbox", { name: "Edit your message" })).toBeNull();
      // Saved unchanged: nothing is sent.
      chat.api.editGroupChannelMessage.mockClear();
      fireEvent.contextMenu(own(), { clientX: 10, clientY: 10 });
      fireEvent.click(within(menuOf()).getByRole("menuitem", { name: /Edit message/ }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await flush();
      expect(chat.api.editGroupChannelMessage).not.toHaveBeenCalled();
    });

    it("shows the server's words when a save is refused, and keeps the editor", async () => {
      const chat = withChange();
      page({ chat });
      await flush();
      await open(rowKey);
      chat.api.editGroupChannelMessage.mockRejectedValueOnce(new RespondError(409, { ok: false, error: "Podium has already sent this message to an agent." }));
      fireEvent.contextMenu(own(), { clientX: 10, clientY: 10 });
      fireEvent.click(within(menuOf()).getByRole("menuitem", { name: /Edit message/ }));
      fireEvent.change(screen.getByRole("textbox", { name: "Edit your message" }), { target: { value: "changed" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await flush();
      expect(screen.getByText("Podium has already sent this message to an agent.")).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Edit your message" })).toBeInTheDocument();
    });

    it("is deleted after a question that names the channel, and leaves a tombstone; a refusal says why and keeps it", async () => {
      const chat = withChange();
      page({ chat });
      await flush();
      await open(rowKey);
      fireEvent.contextMenu(own(), { clientX: 10, clientY: 10 });
      fireEvent.click(within(menuOf()).getByRole("menuitem", { name: /Delete message/ }));
      const ask = screen.getByRole("alertdialog", { name: "Delete this message?" });
      expect(ask).toHaveTextContent("It will be deleted for everyone in platform-team, and the agents there will not see it.");
      chat.api.deleteGroupChannelMessage.mockRejectedValueOnce(new RespondError(409, { ok: false, error: "It is locked." }));
      fireEvent.click(within(ask).getByRole("button", { name: /^Delete/ }));
      await flush();
      expect(screen.getByText("It is locked.")).toBeInTheDocument();
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Delete/ }));
      await flush();
      expect(chat.api.deleteGroupChannelMessage).toHaveBeenLastCalledWith(GID, "gm2");
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(thread().querySelector(".ed-del")).toHaveTextContent(/This message was deleted by You/);
    });

    it("can be left alone: cancelling the question keeps the message", async () => {
      const chat = withChange();
      page({ chat });
      await flush();
      await open(rowKey);
      fireEvent.contextMenu(own(), { clientX: 10, clientY: 10 });
      fireEvent.click(within(menuOf()).getByRole("menuitem", { name: /Delete message/ }));
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(chat.api.deleteGroupChannelMessage).not.toHaveBeenCalled();
    });
  });

  describe("the row's menu", () => {
    const menuItems = () => within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent);
    const openMenu = () => fireEvent.click(within(row(rowKey)).getByRole("button", { name: "Actions for platform-team" }));

    it("pauses and disconnects the person's own agents in it, and never offers to remove its messages", async () => {
      const chat = withChannel();
      page({ chat });
      await flush();
      openMenu();
      expect(menuItems()).toEqual(["Pause my agents in platform-team", "Disconnect my agents"]);
      expect(screen.getByRole("menu")).toHaveTextContent("No one can remove the messages of a group channel.");
      fireEvent.click(screen.getByRole("menuitem", { name: "Pause my agents in platform-team" }));
      await flush();
      expect(chat.api.pauseGroupChannel).toHaveBeenCalledWith(GID, true);
      expect(within(row(rowKey)).getByText("Agents paused")).toBeInTheDocument();
      openMenu();
      expect(menuItems()[0]).toBe("Resume my agents in platform-team");
      fireEvent.click(screen.getByRole("menuitem", { name: "Resume my agents in platform-team" }));
      await flush();
      expect(chat.api.pauseGroupChannel).toHaveBeenLastCalledWith(GID, false);
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect my agents" }));
      await flush();
      expect(chat.api.disconnectGroupChannel).toHaveBeenCalledWith(GID, true);
      expect(within(row(rowKey)).getByText("Your agents are disconnected")).toBeInTheDocument();
      openMenu();
      expect(menuItems()[1]).toBe("Reconnect my agents");
    });

    it("says why when a pause by an Admin for everyone holds, and does not send the resume", async () => {
      const chat = withChannel({ paused: true, pausedForEveryone: true, pausedByAdmin: "Dana" });
      page({ chat });
      await flush();
      openMenu();
      const item = screen.getByRole("menuitem", { name: /^Resume agents in platform-team/ });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("menu")).toHaveTextContent("Paused for everyone by Dana (an Admin). Only an Admin can resume it.");
      fireEvent.click(item);
      await flush();
      expect(chat.api.pauseGroupChannel).not.toHaveBeenCalled();
    });

    it("says why Reconnect is off when an Admin disconnected the agents for everyone, and does not send it", async () => {
      const chat = withChannel({ disconnected: true, disconnectedForEveryone: true });
      page({ chat });
      await flush();
      openMenu();
      const item = screen.getByRole("menuitem", { name: /^Reconnect my agents/ });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("menu")).toHaveTextContent("Disconnected for everyone by an Admin. Only an Admin can reconnect them.");
      fireEvent.click(item);
      await flush();
      expect(chat.api.disconnectGroupChannel).not.toHaveBeenCalled();
    });

    it("says why when the server refuses the change, and changes nothing", async () => {
      const chat = withChannel();
      page({ chat });
      await flush();
      chat.api.pauseGroupChannel.mockRejectedValueOnce(new RespondError(404, { ok: false, error: "There is no such conversation." }));
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Pause my agents in platform-team" }));
      await flush();
      expect(screen.getByTestId("chat-action-error")).toHaveTextContent("Could not pause platform-team: There is no such conversation. Nothing changed. Try again.");
      chat.api.disconnectGroupChannel.mockRejectedValueOnce(new RespondError(404, { ok: false, error: "There is no such conversation." }));
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect my agents" }));
      await flush();
      expect(screen.getByTestId("chat-action-error")).toHaveTextContent("Could not disconnect your agents: There is no such conversation. Nothing changed. Try again.");
    });
  });

  it("says in the header, and keeps the box on, when the person's agents are paused or disconnected: it does not stop the people", async () => {
    const chat = withChannel({ paused: true, pausedForEveryone: true, pausedByAdmin: "Dana" });
    page({ chat });
    await flush();
    await open(rowKey);
    expect(within(thread()).getByTestId("chat-group-held")).toHaveTextContent("Agents paused for everyone");
    expect(box()).not.toBeDisabled();
    expect(within(thread()).getByText(/An Admin paused the agents in this channel: a message that names one of them is not sent to it. Only an Admin can resume them./)).toBeInTheDocument();
    cleanup();
    page({ chat: withChannel({ disconnected: true }) });
    await flush();
    await open(rowKey);
    expect(within(thread()).getByTestId("chat-group-held")).toHaveTextContent("Your agents are disconnected");
    cleanup();
    page({ chat: withChannel({ paused: true }) });
    await flush();
    await open(rowKey);
    expect(within(thread()).getByTestId("chat-group-held")).toHaveTextContent("Your agents are paused");
    expect(box()).not.toBeDisabled();
  });

  describe("Add my agents", () => {
    const panel = async () => {
      await open(rowKey);
      fireEvent.click(within(thread()).getByTestId("chat-members-toggle"));
      fireEvent.click(screen.getByTestId("chat-group-add-agents"));
      return screen.getByTestId("chat-group-own-agents");
    };

    it("offers the person's own running agents, the one in the channel with Remove and the others with Add, and no one else's", async () => {
      page({ chat: withChannel() });
      await flush();
      const own = await panel();
      expect(screen.getByTestId("chat-group-add-agents")).toHaveAttribute("aria-expanded", "true");
      expect(within(own).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["claude-dashboardRemove", "TesterAdd", "infra-notesAdd"]);
      expect(within(own).queryByText("old-agent")).toBeNull();
      fireEvent.click(screen.getByTestId("chat-group-add-agents"));
      expect(screen.queryByTestId("chat-group-own-agents")).toBeNull();
    });

    it("adds an agent, which then lists in the channel for its person, and takes it out again", async () => {
      const chat = withChannel();
      page({ chat });
      await flush();
      const own = await panel();
      fireEvent.click(within(own).getByRole("button", { name: "Add Tester to platform-team" }));
      await flush();
      expect(chat.api.addGroupChannelAgent).toHaveBeenCalledWith(GID, "s-tester");
      expect(screen.getByText("Added Tester to platform-team.")).toBeInTheDocument();
      expect(within(screen.getByTestId("chat-members")).getAllByText("Joined by you")).toHaveLength(2);
      fireEvent.click(within(screen.getByTestId("chat-group-own-agents")).getByRole("button", { name: "Take Tester out of platform-team" }));
      await flush();
      expect(chat.api.removeGroupChannelAgent).toHaveBeenCalledWith(GID, "s-tester");
      expect(screen.getByText("Took Tester out of platform-team.")).toBeInTheDocument();
      expect(within(screen.getByTestId("chat-group-own-agents")).getByRole("button", { name: "Add Tester to platform-team" })).toBeInTheDocument();
    });

    it("says why when the server refuses or fails, and changes nothing", async () => {
      const chat = withChannel();
      page({ chat });
      await flush();
      const own = await panel();
      chat.api.addGroupChannelAgent.mockRejectedValueOnce(new RespondError(403, { ok: false, error: "That agent is not yours." }));
      fireEvent.click(within(own).getByRole("button", { name: "Add Tester to platform-team" }));
      await flush();
      expect(within(own).getByRole("alert")).toHaveTextContent("That agent is not yours.");
      chat.api.removeGroupChannelAgent.mockRejectedValueOnce(new Error("offline"));
      fireEvent.click(within(own).getByRole("button", { name: "Take claude-dashboard out of platform-team" }));
      await flush();
      expect(within(own).getByRole("alert")).toHaveTextContent("Could not take the agent out");
      expect(within(own).getByRole("alert")).toHaveTextContent("Nothing changed.");
    });

    it("says so when none of the person's agents is running", async () => {
      const w = world();
      w.groupChannels = [gch({ agents: [] })];
      w.gcItems[GID] = items();
      w.overview.agents = [];
      page({ chat: fakeChat(w) });
      await flush();
      const own = await panel();
      expect(within(own).getByText("None of your agents is running.")).toBeInTheDocument();
    });
  });

  it("passes the axe rules jsdom can judge, with the thread, the members panel with Add my agents open, and the row menu (docs/PATTERNS.md, an accessibility case)", async () => {
    vi.useRealTimers();
    const { container } = page({ chat: withChannel() });
    await flush();
    await open(rowKey);
    // The same rules as the accessibility case above; contrast, target size and scrolling are judged in a real browser.
    const run = async () => {
      const r = await axe.run(container, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
        rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false }, "scrollable-region-focusable": { enabled: false }, "link-in-text-block": { enabled: false }, region: { enabled: false } },
      });
      return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
    };
    expect(within(thread()).getAllByTestId("chat-group-line").length).toBeGreaterThan(0);
    expect(await run()).toEqual([]);
    fireEvent.click(within(thread()).getByTestId("chat-members-toggle"));
    fireEvent.click(screen.getByTestId("chat-group-add-agents"));
    expect(within(screen.getByTestId("chat-group-own-agents")).getAllByRole("button").length).toBeGreaterThan(1);
    expect(await run()).toEqual([]);
    fireEvent.click(within(row(rowKey)).getByRole("button", { name: "Actions for platform-team" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(await run()).toEqual([]);
  });

  it("says in the header that agents are disconnected for everyone and that only an Admin can reconnect them", async () => {
    page({ chat: withChannel({ disconnected: true, disconnectedForEveryone: true }) });
    await flush();
    await open(rowKey);
    expect(within(thread()).getByTestId("chat-group-held")).toHaveTextContent("Agents disconnected for everyone");
    expect(thread()).toHaveTextContent("Only an Admin can reconnect them.");
  });

  it("reads no group channels while an Admin reads as someone else, not even after an action reads the page again", async () => {
    const w = world();
    w.groupChannels = [gch()];
    w.gcItems[GID] = items();
    w.overview.me = { id: 9, name: "Root", admin: true, person: true };
    w.overview.people = [{ name: "Root", you: true }, { name: "Maya", you: false }];
    w.overview.channels = [channelOf("general", { can: ADMIN_CAN }), channelOf("group", { name: "My group" })];
    w.owners = { Maya: { channels: [channelOf("general", { can: ADMIN_CAN }), channelOf("group", { thread: "group:maya" })], directs: [], conversations: [], me: { id: 2, name: "Root", admin: true, person: true } } };
    const chat = fakeChat(w);
    page({ chat, me: ROOT });
    await flush();
    fireEvent.change(screen.getByTestId("chat-read-as"), { target: { value: "Maya" } });
    await flush();
    chat.api.groupChannels.mockRejectedValue(new Error("down"));
    chat.api.groupChannels.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Actions for General" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Pause General for everyone" }));
    await flush();
    expect(chat.api.pause).toHaveBeenCalled();
    expect(chat.api.groupChannels).not.toHaveBeenCalled();
    expect(screen.queryByText(/Could not read your group channels/)).toBeNull();
  });

  it("is not listed while an Admin reads as someone else, and the list is the viewer's own again afterward", async () => {
    const w = world();
    w.groupChannels = [gch()];
    w.gcItems[GID] = items();
    w.overview.me = { id: 9, name: "Root", admin: true, person: true };
    w.overview.people = [{ name: "Root", you: true }, { name: "Maya", you: false }];
    w.owners = { Maya: { channels: [channelOf("general"), channelOf("group", { name: "My group" })], directs: [], conversations: [], me: { id: 2, name: "Root", admin: true, person: true } } };
    const chat = fakeChat(w);
    page({ chat, me: ROOT });
    await flush();
    expect(screen.getByTestId(`chat-row-${rowKey}`)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("chat-read-as"), { target: { value: "Maya" } });
    await flush();
    expect(screen.queryByTestId(`chat-row-${rowKey}`)).toBeNull();
  });
});

describe("an Admin reads a group channel they are not in, and its members are told (#1490, DECISIONS 88 rule 8)", () => {
  const GID = 7;
  const other = (over: Partial<GroupChannelOther> = {}): GroupChannelOther => ({ id: `gch:${GID}`, groupId: GID, name: "docs-team", members: 3, adminReading: [], ...over });
  const text = (id: string, body: string): GroupChannelItem => ({ kind: "message", message: cmsg(id, body, { createdAt: T0 - 60_000, updatedAt: T0 - 60_000, mine: false, authorName: "Ines", authorRef: "Ines" }) });
  const rowOf = `g:${GID}`;
  /** An Admin with a name of their own, who is in no group channel and sees `docs-team` under Group channels. */
  const asAdmin = (over: Partial<Fake> = {}, namedAdmin = true) => {
    const w = world(over);
    w.overview.me = { id: 9, name: "Root", admin: true, person: namedAdmin };
    w.gcOthers = [other()];
    w.gcItems[GID] = [text("g1", "The draft is in.")];
    return fakeChat(w);
  };
  const readAs = async () => {
    await open(rowOf);
    fireEvent.click(screen.getByTestId("chat-group-read-as-admin"));
    await flush();
  };

  it("lists the channels the Admin is not in under Group channels, marked as telling its members, and reads nothing yet", async () => {
    const chat = asAdmin();
    page({ chat, me: ROOT });
    await flush();
    const r = row(rowOf);
    expect(document.querySelector("#sec-gr")).toHaveTextContent("Group channels");
    expect(within(r).getByText("docs-team")).toBeInTheDocument();
    expect(within(r).getByText("3 members")).toBeInTheDocument();
    expect(within(r).getByText("Reading tells members")).toBeInTheDocument();
    await open(rowOf);
    expect(screen.getByTestId("chat-group-before-read")).toHaveTextContent("You are not a member. You can read it as an Admin, after a warning, and every member is told.");
    expect(chat.api.readGroupChannel).not.toHaveBeenCalled();
    expect(chat.api.groupChannelMessages).not.toHaveBeenCalled();
  });

  it("reads a thread of a channel the Admin is not in through the read route, after the same warning, and cannot reply (#1608)", async () => {
    const chat = asAdmin();
    const root = chat.w.gcItems[GID]!.find((i) => i.kind === "message")!;
    if (root.kind !== "message") throw new Error("not a message");
    root.message.replyCount = 1;
    root.message.lastReplyAt = T0;
    chat.w.threads = { g1: { root: root.message, replies: [cmsg("gr1", "Reviewed.", { mine: false, authorName: "Ines", authorRef: "Ines", threadOf: "g1" })] } };
    page({ chat, me: ROOT });
    await flush();
    await readAs();
    fireEvent.click(screen.getByTestId("chat-group-confirm-read"));
    await flush();
    expect(chat.api.groupChannelThread).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("chat-reply-count"));
    await flush();
    expect(chat.api.readGroupChannelThread).toHaveBeenCalledWith(GID, "g1", { before: null, limit: 50 });
    expect(chat.api.groupChannelThread).not.toHaveBeenCalled();
    const panel = screen.getByTestId("chat-members");
    expect(within(panel).getAllByRole("tab").map((t) => t.textContent?.replace(/\s*\d+$/, ""))).toEqual(["Pinned", "Thread"]);
    expect(within(within(panel).getByRole("region", { name: "Replies, oldest first" })).getAllByTestId("chat-message")).toHaveLength(1);
    expect(within(panel).getByRole("textbox", { name: "Reply in thread" })).toBeDisabled();
    expect(panel).toHaveTextContent("You are reading as an Admin, so nothing can be sent here.");
  });

  it("asks first, says who is told and what is logged, and cancelling reads nothing", async () => {
    const chat = asAdmin();
    page({ chat, me: ROOT });
    await flush();
    await readAs();
    const warning = screen.getByTestId("chat-group-warning");
    expect(warning).toHaveTextContent("docs-team is a private channel. Reading it tells all 3 members, in the console and in podium-reporter, for as long as you read. Podium logs who read it, whose it is and when, never the text.");
    expect(warning).toHaveTextContent("Root (an Admin) is reading this channel.");
    expect(within(warning).getByRole("button", { name: "Read and tell 3 members" })).toBeInTheDocument();
    fireEvent.click(within(warning).getByRole("button", { name: "Cancel" }));
    await flush();
    expect(screen.queryByTestId("chat-group-warning")).toBeNull();
    expect(chat.api.readGroupChannel).not.toHaveBeenCalled();
    expect(screen.queryByText("The draft is in.")).toBeNull();
  });

  it("reads after the warning, says nothing can be sent, pings to keep the read live and stops when the Admin does", async () => {
    const jest = vi.useFakeTimers({ toFake: ["Date", "setInterval"] });
    jest.setSystemTime(T0);
    const chat = asAdmin();
    chat.w.gcNote = { channel: "docs-team", told: 3, empty: false, unreachable: false, sole: false };
    chat.w.gcReads = [{ admin: "Root", startedAt: T0 - 1000, lastSeenAt: T0, kind: "read" }];
    page({ chat, me: ROOT });
    await flush();
    await readAs();
    fireEvent.click(screen.getByTestId("chat-group-confirm-read"));
    await flush();
    expect(chat.api.readGroupChannel).toHaveBeenCalledWith(GID, expect.objectContaining({ limit: 50 }));
    expect(screen.getByText("The draft is in.")).toBeInTheDocument();
    expect(screen.getByTestId("chat-group-admin-reading")).toHaveTextContent("You are reading docs-team as an Admin. You cannot send here. All 3 members are told, in the console and in the reporter, while you read. Podium logs that you read it, never the text.");
    expect(screen.getByTestId("chat-group-read-record")).toHaveTextContent("Root (an Admin) read this channel on");
    expect(screen.getByTestId("chat-box")).toBeDisabled();
    expect(screen.queryByTestId("chat-members-toggle")).toBeNull();
    expect(screen.queryByTestId("chat-group-sole-admin")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(chat.api.readingGroupChannel).toHaveBeenCalledWith(GID);
    chat.api.readingGroupChannel.mockClear();
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(chat.api.readingGroupChannel).not.toHaveBeenCalled();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent.click(screen.getByTestId("chat-group-stop-reading"));
    await flush();
    expect(screen.getByTestId("chat-group-before-read")).toBeInTheDocument();
    expect(screen.queryByText("The draft is in.")).toBeNull();
  });

  it("returns to the warning when a ping is answered 409, because the read is no longer open, and makes no read of its own", async () => {
    const jest = vi.useFakeTimers({ toFake: ["Date", "setInterval"] });
    jest.setSystemTime(T0);
    const chat = asAdmin();
    chat.w.gcNote = { channel: "docs-team", told: 3, empty: false, unreachable: false, sole: false };
    page({ chat, me: ROOT });
    await flush();
    await readAs();
    fireEvent.click(screen.getByTestId("chat-group-confirm-read"));
    await flush();
    expect(screen.getByTestId("chat-group-admin-reading")).toBeInTheDocument();
    chat.api.readingGroupChannel.mockRejectedValueOnce(new RespondError(409, { ok: false, error: "This read is not open any more.", code: "confirm" }));
    const reads = chat.api.readGroupChannel.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    await flush();
    expect(screen.getByTestId("chat-group-before-read")).toBeInTheDocument();
    expect(screen.queryByTestId("chat-group-admin-reading")).toBeNull();
    expect(screen.queryByTestId("chat-group-warning")).toBeNull();
    expect(chat.api.readGroupChannel.mock.calls.length).toBe(reads);
  });

  it("returns an Admin who was a member to the page before the read when they are removed from the open channel", async () => {
    const w = world();
    w.overview.me = { id: 9, name: "Root", admin: true, person: true };
    w.groupChannels = [{ id: "gch:7", groupId: 7, name: "docs-team", thread: "gch:7", unread: 0, mentions: 0, paused: false, pausedByAdmin: null, pausedForEveryone: false, disconnected: false, disconnectedForEveryone: false, agents: [], people: [{ name: "Root", you: true }, { name: "Maya", you: false }], adminReading: [], can: { pause: true, disconnect: true, stopEveryone: false } }];
    w.gcItems[7] = [text("g1", "The draft is in.")];
    const p = page({ chat: fakeChat(w), me: ROOT });
    await flush();
    await open("g:7");
    expect(screen.getByTestId("chat-group-channel")).toBeInTheDocument();
    w.groupChannels = [];
    w.gcOthers = [other()];
    p.signal();
    await flush();
    expect(screen.getByTestId("chat-group-before-read")).toBeInTheDocument();
    expect(screen.queryByTestId("chat-group-channel")).toBeNull();
  });

  it("tells the Admin when no one is in the channel, and when they are the only Admin as well", async () => {
    const chat = asAdmin();
    chat.w.gcOthers = [other({ members: 0 })];
    chat.w.gcNote = { channel: "docs-team", told: 1, empty: true, unreachable: false, sole: false };
    page({ chat, me: ROOT });
    await flush();
    await readAs();
    expect(screen.getByTestId("chat-group-warning")).toHaveTextContent("No one is in it now, so the other Admins are told that you read it.");
    fireEvent.click(screen.getByRole("button", { name: "Read and tell the other Admins" }));
    await flush();
    expect(screen.getByTestId("chat-group-empty-told")).toHaveTextContent("No one is in this channel, so the other Admins were told.");
    expect(screen.getByTestId("chat-group-admin-reading")).toHaveTextContent("No one is in it to be told.");
    cleanup();
    const alone = asAdmin();
    alone.w.gcOthers = [other({ members: 0 })];
    alone.w.gcNote = { channel: "docs-team", told: 0, empty: true, unreachable: true, sole: true };
    page({ chat: alone, me: ROOT });
    await flush();
    await readAs();
    fireEvent.click(screen.getByTestId("chat-group-confirm-read"));
    await flush();
    expect(screen.getByTestId("chat-group-sole-admin")).toHaveTextContent("You are the only Admin, so no other Admin was told.");
    expect(screen.queryByTestId("chat-group-empty-told")).toBeNull();
    cleanup();
    // A sole Admin sees it on a channel that has members too, and the members are still told.
    const withMembers = asAdmin();
    withMembers.w.gcNote = { channel: "docs-team", told: 3, empty: false, unreachable: false, sole: true };
    page({ chat: withMembers, me: ROOT });
    await flush();
    await readAs();
    fireEvent.click(screen.getByTestId("chat-group-confirm-read"));
    await flush();
    expect(screen.getByTestId("chat-group-sole-admin")).toHaveTextContent("You are the only Admin, so no other Admin was told.");
    expect(screen.getByTestId("chat-group-admin-reading")).toHaveTextContent("All 3 members are told");
  });

  it("offers the admin secret no read, and says a named Admin is needed", async () => {
    const chat = asAdmin({}, false);
    page({ chat, me: ROOT });
    await flush();
    expect(within(row(rowOf)).getByText("Needs a named Admin")).toBeInTheDocument();
    await open(rowOf);
    expect(screen.getByTestId("chat-group-before-read")).toHaveTextContent("The admin secret cannot read a group channel.");
    expect(screen.queryByTestId("chat-group-read-as-admin")).toBeNull();
    expect(chat.api.groupChannelReads).not.toHaveBeenCalled();
    expect(chat.api.readGroupChannel).not.toHaveBeenCalled();
  });

  it("shows another Admin who reads a channel, and the records of earlier reads, before the Admin reads it themselves", async () => {
    const chat = asAdmin();
    chat.w.gcOthers = [other({ members: 0, adminReading: [live("Priya")] })];
    chat.w.gcReads = [{ admin: "Priya", startedAt: T0 - 86_400_000, lastSeenAt: T0 - 86_400_000, kind: "read" }];
    page({ chat, me: ROOT });
    await flush();
    expect(within(row(rowOf)).getByText("Admin reading")).toBeInTheDocument();
    await open(rowOf);
    expect(screen.getByTestId("chat-group-reading-banner")).toHaveTextContent("Priya (an Admin) is reading this channel.");
    expect(screen.getByTestId("chat-group-records")).toHaveTextContent("Priya (an Admin) read this channel on");
  });

  it("names every Admin who reads a channel to its members in a red notice, with a record line that stays", async () => {
    const w = world();
    w.groupChannels = [{ id: `gch:5`, groupId: 5, name: "platform-team", thread: "gch:5", unread: 0, mentions: 0, paused: false, pausedByAdmin: null, pausedForEveryone: false, disconnected: false, disconnectedForEveryone: false, agents: [], people: [{ name: "Ed", you: true }, { name: "Maya", you: false }], adminReading: [live("Dana"), live("Priya")], can: { pause: true, disconnect: true, stopEveryone: false } }];
    w.gcItems[5] = [];
    w.gcReads = [{ admin: "Dana", startedAt: T0 - 120_000, lastSeenAt: T0 - 1000, kind: "read" }];
    page({ chat: fakeChat(w) });
    await flush();
    await open("g:5");
    expect(screen.getByTestId("chat-group-reading-banner")).toHaveTextContent("Dana (an Admin) and Priya (an Admin) are reading this channel. Everyone in it is told while an Admin reads.");
    expect(screen.getByTestId("chat-group-read-record")).toHaveTextContent("Dana (an Admin) read this channel on");
  });

  it("clears a member's red notice and an Admin's tag about 30 seconds after the last ping, with no signal to move the page (#1490)", async () => {
    const jest = vi.useFakeTimers({ toFake: ["Date", "setInterval", "setTimeout"] });
    jest.setSystemTime(T0);
    const w = world();
    w.groupChannels = [{ id: "gch:5", groupId: 5, name: "platform-team", thread: "gch:5", unread: 0, mentions: 0, paused: false, pausedByAdmin: null, pausedForEveryone: false, disconnected: false, disconnectedForEveryone: false, agents: [], people: [{ name: "Ed", you: true }, { name: "Maya", you: false }], adminReading: [live("Dana", T0 - 5000, T0 + 30_000)], can: { pause: true, disconnect: true, stopEveryone: false } }];
    w.gcItems[5] = [];
    page({ chat: fakeChat(w) });
    await flush();
    await open("g:5");
    expect(screen.getByTestId("chat-group-reading-banner")).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(40_000);
    });
    await flush();
    expect(screen.queryByTestId("chat-group-reading-banner")).toBeNull();
    // The Admin who is not in a channel sees the same tag go.
    cleanup();
    const o = world();
    o.overview.me = { id: 9, name: "Root", admin: true, person: true };
    o.gcOthers = [{ id: "gch:7", groupId: 7, name: "docs-team", members: 3, adminReading: [live("Priya", T0 - 5000, T0 + 30_000)] }];
    page({ chat: fakeChat(o), me: ROOT });
    await flush();
    expect(within(row("g:7")).getByText("Admin reading")).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(40_000);
    });
    await flush();
    expect(within(row("g:7")).queryByText("Admin reading")).toBeNull();
  });

  it("words the warning for a search of group channels (#1036), which tells the members of every channel it searches", async () => {
    const { ReadWarning } = await import("./components/GroupChannelReads");
    const onRead = vi.fn();
    render(<ReadWarning name="" members={0} as="Root" search onCancel={() => {}} onRead={onRead} />);
    expect(screen.getByTestId("chat-group-warning")).toHaveTextContent("Searching tells every member of the channels it searches, in the console and in podium-reporter, when it runs.");
    expect(screen.getByText("Search group channels as an Admin?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Search and tell the members" }));
    expect(onRead).toHaveBeenCalled();
  });
});

describe("pins in a conversation (#1036)", () => {
  const msgs = () => within(thread()).getAllByTestId("chat-message");
  const said = () => screen.getAllByTestId("chat-msg-said")[0]!;
  /** A world with these messages of General already pinned, by Ed (person 1) or by Maya (person 2). */
  const pinned = (ids: [string, 1 | 2][], over: (w: Fake) => void = () => {}) => {
    const w = world();
    w.channels.general.messages = w.channels.general.messages.map((m) => (m.mine ? { ...m, canChange: true } : m));
    w.pins = { "/channels/general": ids.map(([id, by], i) => ({ messageId: id, byId: by, byName: by === 1 ? "Ed" : "Maya", at: T0 + i })) };
    for (const [id, by] of ids) {
      const m = w.channels.general.messages.find((x) => x.id === id)!;
      m.pinned = { byId: by, byName: by === 1 ? "Ed" : "Maya", at: T0 };
    }
    over(w);
    return fakeChat(w);
  };

  it("pins another's message from its own menu, and the marker, the header's count and the strip follow the chat signal", async () => {
    const p = page();
    await flush();
    expect(within(thread()).queryByRole("region", { name: "Pinned in General" })).toBeNull();
    fireEvent.contextMenu(msgs()[0]!);
    const menu = screen.getByRole("menu", { name: "Message by Maya" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open thread", "Pin message", "Message Maya", "Mention Maya"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Pin message" }));
    await chooseJustMe();
    expect(p.chat.api.pin).toHaveBeenCalledWith("/channels/general", "g1", null, "me");
    expect(said()).toHaveTextContent("Message pinned.");
    expect(within(thread()).getByRole("region", { name: "Pinned in General" })).toHaveTextContent("Heads up: staging restarts at 17:00.");
    p.signal();
    await flush();
    expect(msgs()[0]).toHaveClass("pn-on");
    expect(within(msgs()[0]!).getByTestId("chat-pinned-by")).toHaveTextContent("Pinned by Ed");
    expect(within(thread()).getByTestId("chat-pin-count")).toHaveTextContent("1 pinned");
  });

  it("says what each pin holds as the board draws it: a waiting request as a clock badge in the strip, a shared memory with how many read it (#1515)", async () => {
    const chat = pinned([["g1", 1], ["g2", 2]], (w) => {
      w.pins!["/channels/general"] = [
        { ...w.pins!["/channels/general"]![0]!, memory: "request", project: "garden-api" },
        { ...w.pins!["/channels/general"]![1]!, memory: "shared", people: 2 },
      ];
      const ms = w.channels.general.messages;
      ms.find((m) => m.id === "g1")!.pinned = { byId: 1, byName: "Ed", at: T0, memory: "request", project: "garden-api" };
      ms.find((m) => m.id === "g2")!.pinned = { byId: 2, byName: "Maya", at: T0, memory: "shared", people: 2 };
    });
    page({ chat });
    await flush();
    const strip = within(thread()).getByRole("region", { name: "Pinned in General" });
    const held = within(strip).getAllByTestId("chat-pin-memory");
    expect(held.map((h) => h.textContent)).toEqual(["Shared memory, 2 people", "Waiting for garden-api's maintainers"]);
    expect(held[1]).toHaveClass("badge", "soon");
    expect(held[1]!.querySelector("svg")).not.toBeNull();
    const marks = within(thread()).getAllByTestId("chat-pinned-by").map((b) => within(b).getByTestId("chat-pin-memory").textContent);
    expect(marks).toEqual(expect.arrayContaining(["Waiting for garden-api", "Shared memory, 2 people"]));
  });

  it("opens the Pinned tab from Show all, unpins there, and the strip goes when the last pin does", async () => {
    const p = page({ chat: pinned([["g1", 1]]) });
    await flush();
    fireEvent.click(within(thread()).getByRole("button", { name: "Show all 1" }));
    await flush();
    const panel = screen.getByRole("complementary", { name: "Right panel of General" });
    expect(within(panel).getByRole("tab", { name: "Pinned 1" })).toHaveAttribute("aria-selected", "true");
    expect(within(panel).getAllByTestId("chat-pinned-row")).toHaveLength(1);
    fireEvent.click(within(panel).getByRole("button", { name: "Unpin the message by Maya" }));
    await flush();
    expect(p.chat.api.unpin).toHaveBeenCalledWith("/channels/general", "g1", null, undefined);
    p.signal();
    await flush();
    expect(within(screen.getByRole("complementary", { name: "Right panel of General" })).getByText("No pinned messages yet. Pin one from its menu.")).toBeInTheDocument();
    expect(within(thread()).queryByRole("region", { name: "Pinned in General" })).toBeNull();
    expect(msgs()[0]).not.toHaveClass("pn-on");
  });

  it("asks what to do with a memory that holds more than the message, and says what became of it (#1515)", async () => {
    const chat = pinned([["g1", 1]]);
    chat.w.pinMemory = { ok: true, holds: "personal", project: null, maintainer: false, shared: false, counts: { versions: 2, resources: 0, links: 1, references: 0 }, related: true, pinnedBy: { id: 1, name: "Ed" } };
    chat.api.unpin.mockImplementationOnce(async () => ({ ok: true as const, notice: null, told: 0, memory: "kept" as const }));
    page({ chat });
    await flush();
    fireEvent.click(within(thread()).getByRole("button", { name: "Unpin the message by Maya" }));
    await flush();
    const dialog = screen.getByRole("alertdialog", { name: "Unpin this message?" });
    expect(within(dialog).getByTestId("chat-unpin-counts")).toHaveTextContent("Versions2");
    expect(chat.api.unpin).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByTestId("chat-unpin-keep"));
    await flush();
    expect(chat.api.unpin).toHaveBeenCalledWith("/channels/general", "g1", null, "keep");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getAllByTestId("chat-msg-said")[0]!).toHaveTextContent("Message unpinned. The memory stays active.");
  });

  it("keeps Edit on your pinned message and turns Delete off with the reason, from the menu and from the Delete key", async () => {
    page({ chat: pinned([["g2", 1]]) });
    await flush();
    const mine = msgs()[1]!;
    fireEvent.contextMenu(mine);
    const menu = screen.getByRole("menu", { name: "Your message" });
    expect(within(menu).getAllByRole("menuitem").map((i) => [i.textContent, i.getAttribute("aria-disabled")])).toEqual([
      ["Edit messageE", null],
      ["Open thread", null],
      ["Unpin message", null],
      ["Delete messageDel", "true"],
    ]);
    expect(menu.querySelector(".why")).toHaveTextContent("This message is pinned, so it is a memory and cannot be removed. Unpin it first.");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Delete message/ }));
    expect(said()).toHaveTextContent("This message is pinned, so it is a memory and cannot be removed. Unpin it first.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.keyDown(menu, { key: "Escape" });
    await flush();
    act(() => msgs()[1]!.focus());
    fireEvent.keyDown(msgs()[1]!, { key: "Delete" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(said()).toHaveTextContent("This message is pinned, so it is a memory and cannot be removed. Unpin it first.");
    fireEvent.keyDown(msgs()[1]!, { key: "e" });
    expect(within(thread()).getByRole("textbox", { name: "Edit your message" })).toBeInTheDocument();
  });

  it("leaves a pin that someone else placed in the menu, off, saying who can unpin it", async () => {
    page({ chat: pinned([["g2", 2]]) });
    await flush();
    fireEvent.contextMenu(msgs()[1]!);
    const unpin = within(screen.getByRole("menu", { name: "Your message" })).getByRole("menuitem", { name: /^Unpin message/ });
    expect(unpin).toHaveAttribute("aria-disabled", "true");
    expect(unpin).toHaveTextContent("Only the person who pinned it, or an Admin, can unpin it.");
  });

  it("shows the server's words when a pin is refused", async () => {
    const chat = fakeChat(world({ pinError: new RespondError(409, { ok: false, error: "That message was deleted, so it cannot be pinned." }) }));
    page({ chat });
    await flush();
    fireEvent.contextMenu(msgs()[0]!);
    fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Pin message" }));
    await flush();
    await chooseJustMe();
    expect(within(screen.getByRole("dialog", { name: "Pin this message as a memory" })).getByRole("alert")).toHaveTextContent("That message was deleted, so it cannot be pinned.");
  });

  it("gives a Direct Message the same three tabs, with its two parties as Members, and its pins through its own route", async () => {
    const w = world();
    w.dms["person:ed|s-notes"]!.messages[0]!.pinned = { byId: 1, byName: "Ed", at: T0 };
    w.pins = { "/dm/person%3Aed/s-notes": [{ messageId: "n1", byId: 1, byName: "Ed", at: T0 }] };
    const p = page({ chat: fakeChat(w) });
    await flush();
    await open("d:dm:person:ed|s-notes");
    expect(p.chat.api.pinStrip).toHaveBeenCalledWith("/dm/person%3Aed/s-notes", 3, null);
    fireEvent.click(within(thread()).getByRole("button", { name: "Show all 1" }));
    await flush();
    const panel = screen.getByRole("complementary", { name: /^Right panel of / });
    expect(within(panel).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Members 2", "Pinned 1", "Thread"]);
    expect(within(panel).getAllByTestId("chat-pinned-row")).toHaveLength(1);
    // The Members tab is a short list of the two parties.
    fireEvent.click(within(panel).getByRole("tab", { name: "Members 2" }));
    expect(within(panel).getAllByRole("listitem").map((i) => i.textContent)).toEqual([expect.stringContaining("Ed"), expect.stringContaining("infra-notes")]);
  });

  it("offers Newest messages while the list is scrolled up, and it goes to the newest message", async () => {
    page();
    await flush();
    const body = thread().querySelector(".ch-body") as HTMLElement;
    Object.defineProperty(body, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 400 });
    expect(within(thread()).queryByTestId("chat-newest")).toBeNull();
    body.scrollTop = 200;
    fireEvent.scroll(body);
    const jump = within(thread()).getByRole("button", { name: "Newest messages" });
    fireEvent.click(jump);
    expect(body.scrollTop).toBe(2000);
    fireEvent.scroll(body);
    expect(within(thread()).queryByTestId("chat-newest")).toBeNull();
  });
});

describe("search in Chat (#1036, mockup/podium-align-chat.html sections 6 to 8)", () => {
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 320))));
  const hit = (id: string, thread: string, text: string, over: Partial<SearchItem> = {}): SearchItem => ({ id, audience: "public", thread, at: T0 - 3_600_000, pinned: false, authorKind: "person", author: "person:2", authorName: "Maya", text, editedAt: null, ...over });
  const field = () => screen.getByRole("searchbox", { name: "Search all your chats" });
  const said = () => document.querySelector('.ch-asec > [role="status"][aria-live="polite"]')!;
  const searchFor = async (words: string) => {
    fireEvent.change(field(), { target: { value: words } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();
  };

  it("puts the field first in the sidebar, above Read as an Admin", async () => {
    const w = world();
    w.overview.me = { id: 9, name: "Root", admin: true, person: true };
    page({ chat: fakeChat(w), me: ROOT });
    await flush();
    const side = screen.getByRole("navigation", { name: "Chat" });
    const first = side.firstElementChild!;
    expect(first).toHaveClass("sx-find");
    expect(first).toContainElement(field());
    expect(first.nextElementSibling).toContainElement(screen.getByRole("heading", { name: "Read as an Admin" }));
  });

  it("shows the results in the thread's place, opens a result's conversation and says so, and Enter shows the results again", async () => {
    const w = world({ found: { public: [hit("g9", "public", "the staging retry loop")], dm: [hit("n9", "dm:person:ed|s-notes", "retry loop in the install steps", { audience: "direct", at: T0 - 60_000 })] } });
    const p = page({ chat: fakeChat(w) });
    await flush();
    await searchFor("retry loop");
    expect(screen.queryByTestId("chat-thread")).toBeNull();
    expect(screen.getByRole("heading", { name: "Results for “retry loop”" })).toHaveFocus();
    expect(screen.getByTestId("chat-split")).toHaveAttribute("data-pane", "thread");
    // No row is marked as the open one while the results are.
    expect(document.querySelector('.ch-side [aria-current="true"]')).toBeNull();
    const hits = screen.getAllByTestId("chat-search-hit");
    expect(hits.map((h) => h.querySelector(".sx-top .nm")!.textContent)).toEqual(["infra-notes", "General"]);
    expect(p.chat.api.search).toHaveBeenCalledWith("public", { query: "retry loop", offset: 0, limit: 50 });
    fireEvent.click(within(hits[0]!).getByRole("button", { name: /^Open the conversation infra-notes/ }));
    await flush();
    expect(screen.queryByTestId("chat-search-pane")).toBeNull();
    expect(thread()).toBeInTheDocument();
    expect(row("d:dm:person:ed|s-notes").querySelector(".ch-row")).toHaveAttribute("aria-current", "true");
    expect(said()).toHaveTextContent(/^Opened infra-notes at its newest messages\. The message you chose was written .+; scroll up to it if it is not in view\.$/);
    // The field keeps the words, and Enter shows the results again.
    expect(field()).toHaveValue("retry loop");
    fireEvent.keyDown(field(), { key: "Enter" });
    await settle();
    expect(screen.getAllByTestId("chat-search-hit")).toHaveLength(2);
    // Clear search empties the field and puts the focus back in it.
    fireEvent.click(screen.getByTestId("chat-search-clear"));
    await settle();
    expect(screen.queryByTestId("chat-search-pane")).toBeNull();
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
  });

  it("opens the conversation a memory's Open the message names (#1515), and says in words one no longer in the list", async () => {
    window.location.hash = chatThreadHash("dm:person:ed|s-notes", T0 - 60_000, "infra-notes");
    page({ chat: fakeChat(world()) });
    await flush();
    expect(row("d:dm:person:ed|s-notes").querySelector(".ch-row")).toHaveAttribute("aria-current", "true");
    expect(said()).toHaveTextContent(/^Opened infra-notes at its newest messages\. The message you chose was written .+; scroll up to it if it is not in view\.$/);
    cleanup();
    window.location.hash = chatThreadHash("convo:gone", T0, "a conversation with Sam");
    page({ chat: fakeChat(world()) });
    await flush();
    expect(said()).toHaveTextContent("A conversation with Sam is no longer in your list, so it cannot be opened.");
  });

  it("closes the results when a conversation is chosen in the sidebar", async () => {
    page({ chat: fakeChat(world({ found: { public: [hit("g9", "public", "retry")] } })) });
    await flush();
    await searchFor("retry");
    expect(screen.getByTestId("chat-search-pane")).toBeInTheDocument();
    await open("c:group");
    expect(screen.queryByTestId("chat-search-pane")).toBeNull();
    expect(thread()).toBeInTheDocument();
  });

  it("keeps an Admin's search their own while they read as someone, and opens a result from their own lists", async () => {
    const w = world({ found: { dm: [hit("n9", "dm:person:ed|s-notes", "retry", { audience: "direct" })] } });
    w.overview.me = { id: 1, name: "Ed", admin: true, person: true };
    w.overview.people = [{ name: "Ed", you: true }, { name: "Maya", you: false }];
    w.owners = { Maya: { directs: [] } };
    page({ chat: fakeChat(w), me: { ...ED, admin: true } });
    await flush();
    fireEvent.change(screen.getByTestId("chat-read-as"), { target: { value: "Maya" } });
    await flush();
    await searchFor("retry");
    expect(screen.getByText(/Search covers your own conversations, never theirs\./)).toBeInTheDocument();
    // The lists on hand are Maya's, so a result of the Admin's own Direct Messages is named by its kind until it opens.
    fireEvent.click(screen.getByRole("button", { name: /^Open the conversation Direct message/ }));
    await flush();
    await flush();
    expect(screen.getByTestId("chat-read-as")).toHaveValue("");
    expect(row("d:dm:person:ed|s-notes").querySelector(".ch-row")).toHaveAttribute("aria-current", "true");
  });

  it("offers an Admin the group channels they are not in, and searches one only after the warning", async () => {
    const w = world({ found: { "group-channels": [hit("x1", "gch:7", "retry in docs", { audience: "gchannel" })] } });
    w.overview.me = { id: 9, name: "Root", admin: true, person: true };
    w.gcOthers = [{ id: "gch:7", groupId: 7, name: "docs-team", members: 3, adminReading: [] }];
    const p = page({ chat: fakeChat(w), me: ROOT });
    await flush();
    await searchFor("retry");
    const conv = screen.getByRole("combobox", { name: "Conversation" });
    fireEvent.change(conv, { target: { value: "docs" } });
    fireEvent.keyDown(conv, { key: "Enter" });
    p.chat.api.search.mockClear();
    await settle();
    expect(p.chat.api.search).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("chat-search-ask"));
    fireEvent.click(screen.getByRole("button", { name: "Search and tell 3 members" }));
    await settle();
    expect(p.chat.api.search).toHaveBeenCalledWith("group-channels", { query: "retry", conversation: "gch:7", picked: [7], confirm: true, offset: 0, limit: 50 });
    expect(screen.getByTestId("chat-search-admin-reading")).toHaveTextContent("You are searching docs-team as an Admin.");
    expect(screen.getAllByTestId("chat-search-hit")[0]).toHaveTextContent("docs-team");
  });
});

describe("threads in Chat (#1608, mockup/podium-align-chat.html sections 2 and 4)", () => {
  const msgs = () => within(thread()).getAllByTestId("chat-message");
  const panel = () => screen.getByTestId("chat-members");
  /** The replies of the open thread: the rows of its own scrolling region, which has no root in it. */
  const replies = () => within(within(panel()).getByRole("region", { name: "Replies, oldest first" })).getAllByTestId("chat-message");
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 320))));
  const R = (n: number, over: Partial<ChannelMessage> = {}) => cmsg(`r${n}`, `Reply number ${n}.`, { mine: false, authorName: "Maya", authorRef: "Maya", createdAt: T0 - (10 - n) * 60_000, threadOf: "g1", ...over });

  /** General with a root, g1, that has three replies. Its main page holds the two messages and no reply, as the server's does. */
  function threaded(over: (w: Fake) => void = () => {}) {
    const w = world();
    const root = w.channels.general.messages[0]!;
    root.replyCount = 3;
    root.lastReplyAt = T0 - 7 * 60_000;
    w.threads = { g1: { root, replies: [R(1), R(2), R(3)] } };
    over(w);
    return fakeChat(w);
  }

  it("shows the count under a root, and opens its thread in the one Thread tab when it is clicked", async () => {
    const p = page({ chat: threaded() });
    await flush();
    // The replies are in the thread and never in the main chat, which holds its two messages and nothing else.
    expect(msgs()).toHaveLength(2);
    const count = within(msgs()[0]!).getByTestId("chat-reply-count");
    expect(count).toHaveTextContent("3 replies");
    expect(count).toHaveTextContent("Last reply");
    expect(count).toHaveAccessibleName("Open thread, 3 replies");
    expect(within(msgs()[1]!).queryByTestId("chat-reply-count")).toBeNull();
    fireEvent.click(count);
    await flush();
    expect(p.chat.api.channelThread).toHaveBeenCalledWith("general", "g1", { before: null, limit: 50 });
    const tabs = within(panel()).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent?.replace(/\s*\d+$/, ""))).toEqual(["Members", "Pinned", "Thread"]);
    expect(within(panel()).getByRole("tab", { name: "Thread" })).toHaveAttribute("aria-selected", "true");
    expect(within(panel()).getByTestId("chat-thread-root")).toHaveTextContent("Heads up: staging restarts at 17:00.");
    expect(within(panel()).getByTestId("chat-thread-count")).toHaveTextContent("3 replies");
    expect(replies().map((r) => r.textContent)).toEqual([expect.stringContaining("Reply number 1."), expect.stringContaining("Reply number 2."), expect.stringContaining("Reply number 3.")]);
    // A reply has no count of its own, and its root in the panel no pill: one level only.
    expect(within(panel()).queryByTestId("chat-reply-count")).toBeNull();
  });

  it("says how to open a thread before any is open, and keeps one Thread tab with no X of its own", async () => {
    page({ chat: threaded() });
    await flush();
    fireEvent.click(within(thread()).getByTestId("chat-members-toggle"));
    fireEvent.click(within(panel()).getByRole("tab", { name: "Thread" }));
    expect(within(panel()).getByTestId("chat-thread-how")).toHaveTextContent("right-click it, long press it, or press Enter on it) and choose Open thread");
    expect(within(panel()).getAllByRole("tab")).toHaveLength(3);
    expect(within(panel()).getAllByRole("button", { name: /close/i })).toHaveLength(1);
  });

  describe("the focus of a thread (#1608)", () => {
    const replyBox = () => within(panel()).getByRole("textbox", { name: /Reply in thread/ });

    it("moves to the reply box when the reply count is pressed, and back to the count when the panel closes", async () => {
      page({ chat: threaded() });
      await flush();
      const count = within(msgs()[0]!).getByTestId("chat-reply-count");
      act(() => count.focus());
      fireEvent.click(count);
      await flush();
      expect(document.activeElement).toBe(replyBox());
      expect(within(panel()).getByRole("tab", { name: "Thread" })).toHaveAttribute("tabindex", "0");
      fireEvent.click(within(panel()).getByRole("button", { name: "Close panel" }));
      await flush();
      expect(document.activeElement).toBe(count);
    });

    it("moves to the reply box from the message menu, and Escape gives the focus back to the message", async () => {
      page({ chat: threaded() });
      await flush();
      act(() => msgs()[0]!.focus());
      fireEvent.keyDown(msgs()[0]!, { key: "Enter" });
      fireEvent.click(within(screen.getByRole("menu", { name: "Message by Maya" })).getByRole("menuitem", { name: "Open thread" }));
      await flush();
      expect(document.activeElement).toBe(replyBox());
      fireEvent.keyDown(document, { key: "Escape" });
      await flush();
      expect(screen.queryByTestId("chat-members")).toBeNull();
      expect(document.activeElement).toBe(msgs()[0]);
    });

    it("moves to the reply box from a pinned thread's title, which unmounts with its tab", async () => {
      const chat = threaded((w) => {
        w.pins = { "/channels/general": [{ messageId: "g1", byId: 2, byName: "Maya", at: T0 }] };
      });
      page({ chat });
      await flush();
      const title = within(within(thread()).getByTestId("chat-pin-strip")).getByTestId("chat-pin-open-thread");
      act(() => title.focus());
      fireEvent.click(title);
      await flush();
      expect(document.activeElement).toBe(replyBox());
      fireEvent.click(within(panel()).getByRole("button", { name: "Close panel" }));
      await flush();
      expect(document.activeElement).toBe(title);
    });
  });

  it("opens a thread from Open thread in the message menu, by right-click and from the keyboard, on any main message", async () => {
    const p = page({ chat: threaded() });
    await flush();
    // Someone else's message.
    fireEvent.contextMenu(msgs()[0]!);
    const menu = screen.getByRole("menu", { name: "Message by Maya" });
    expect(within(menu).getAllByRole("menuitem")[0]).toHaveTextContent("Open thread");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open thread" }));
    await flush();
    expect(p.chat.api.channelThread).toHaveBeenCalledWith("general", "g1", expect.anything());
    expect(screen.queryByRole("menu")).toBeNull();
    expect(replies()).toHaveLength(3);
    // Your own message, with no thread yet: the thread is asked for and the server's 404 is said in words.
    act(() => msgs()[1]!.focus());
    fireEvent.keyDown(msgs()[1]!, { key: "Enter" });
    fireEvent.click(within(screen.getByRole("menu", { name: "Your message" })).getByRole("menuitem", { name: "Open thread" }));
    await flush();
    expect(p.chat.api.channelThread).toHaveBeenCalledWith("general", "g2", expect.anything());
    expect(within(panel()).getByTestId("chat-thread-gone")).toHaveTextContent("This thread cannot be read.");
    expect(within(panel()).getByRole("tab", { name: "Thread" })).toHaveAttribute("aria-selected", "true");
  });

  it("offers Pin message and Pin thread on a root with replies, and the one pin does both", async () => {
    const p = page({ chat: threaded() });
    await flush();
    fireEvent.contextMenu(msgs()[0]!);
    const menu = screen.getByRole("menu", { name: "Message by Maya" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open thread", "Pin message", "Pin thread", "Message Maya", "Mention Maya"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Pin thread" }));
    await chooseJustMe();
    expect(p.chat.api.pin).toHaveBeenCalledWith("/channels/general", "g1", null, "me");
  });

  it("swaps to another thread in the same tab, and a reply is not offered Open thread or Pin", async () => {
    const chat = threaded((w) => {
      const second = w.channels.general.messages[1]!;
      second.replyCount = 1;
      second.lastReplyAt = T0;
      w.threads!.g2 = { root: second, replies: [R(9, { threadOf: "g2" })] };
    });
    const p = page({ chat });
    await flush();
    fireEvent.click(within(msgs()[0]!).getByTestId("chat-reply-count"));
    await flush();
    expect(replies()).toHaveLength(3);
    // A reply's menu has Edit and Delete only: one level, and a reply is pinned through its root.
    fireEvent.contextMenu(replies()[0]!);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(within(msgs()[1]!).getByTestId("chat-reply-count"));
    await flush();
    expect(p.chat.api.channelThread).toHaveBeenLastCalledWith("general", "g2", expect.anything());
    expect(replies()).toHaveLength(1);
    expect(within(panel()).getAllByRole("tab")).toHaveLength(3);
  });

  it("changes the count and the thread on the chat signal, with no reload", async () => {
    const p = page({ chat: threaded() });
    await flush();
    fireEvent.click(within(msgs()[0]!).getByTestId("chat-reply-count"));
    await flush();
    const t = p.chat.w.threads!.g1!;
    t.replies = [...t.replies, R(4)];
    t.root.replyCount = 4;
    t.root.lastReplyAt = T0;
    p.chat.api.channelThread.mockClear();
    p.chat.api.channelMessages.mockClear();
    p.signal();
    await flush();
    expect(p.chat.api.channelThread).toHaveBeenCalledTimes(1);
    expect(replies()).toHaveLength(4);
    expect(within(panel()).getByTestId("chat-thread-count")).toHaveTextContent("4 replies");
    expect(within(msgs()[0]!).getByTestId("chat-reply-count")).toHaveTextContent("4 replies");
  });

  it("writes a reply with threadOf, shows it in the thread and not in the main chat, and updates the root's count", async () => {
    const p = page({ chat: threaded() });
    await flush();
    fireEvent.click(within(msgs()[0]!).getByTestId("chat-reply-count"));
    await flush();
    const reply = within(panel()).getByRole("textbox", { name: "Reply in thread" }) as HTMLTextAreaElement;
    expect(reply).toHaveAttribute("placeholder", "Reply in thread");
    expect(panel()).toHaveTextContent("Replies stay in this thread. Enter sends.");
    fireEvent.change(reply, { target: { value: "Looks good to me" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    await flush();
    expect(p.chat.api.post).toHaveBeenCalledWith("general", "Looks good to me", "g1");
    expect(replies()).toHaveLength(4);
    expect(replies()[3]).toHaveTextContent("Looks good to me");
    expect(msgs()).toHaveLength(2);
    expect(within(msgs()[0]!).getByTestId("chat-reply-count")).toHaveTextContent("4 replies");
    expect(reply.value).toBe("");
    // The main chat's own box is untouched by the reply box, and a main message has no threadOf.
    const main = within(thread()).getByTestId("chat-box");
    fireEvent.change(main, { target: { value: "A main message" } });
    fireEvent.keyDown(main, { key: "Enter" });
    await flush();
    expect(p.chat.api.post).toHaveBeenLastCalledWith("general", "A main message");
  });

  it("says the server's words when a reply is refused, and keeps the draft", async () => {
    const chat = threaded();
    page({ chat });
    await flush();
    fireEvent.click(within(msgs()[0]!).getByTestId("chat-reply-count"));
    await flush();
    chat.api.post.mockRejectedValueOnce(new RespondError(404, { ok: false, error: "There is no such message to start a thread on in this place.", code: "thread-not-found" }));
    const reply = within(panel()).getByRole("textbox", { name: "Reply in thread" }) as HTMLTextAreaElement;
    fireEvent.change(reply, { target: { value: "Too late" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    await flush();
    expect(within(panel()).getByText("There is no such message to start a thread on in this place.")).toBeInTheDocument();
    expect(reply.value).toBe("Too late");
  });

  it("edits and deletes your own reply through the message's own routes, and offers nothing on another's", async () => {
    const chat = threaded((w) => {
      w.threads!.g1!.replies.push(R(5, { mine: true, authorName: "Ed", authorRef: "Ed", canChange: true }));
    });
    page({ chat });
    await flush();
    fireEvent.click(within(msgs()[0]!).getByTestId("chat-reply-count"));
    await flush();
    const mine = replies()[3]!;
    fireEvent.contextMenu(mine);
    const menu = screen.getByRole("menu", { name: "Your message" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Edit messageE", "Delete messageDel"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Edit message/ }));
    const editor = within(panel()).getByRole("textbox", { name: "Edit your message" });
    chat.api.editChannelMessage.mockResolvedValueOnce({ ok: true, message: R(5, { mine: true, authorName: "Ed", authorRef: "Ed", canChange: true, text: "Edited reply", editedAt: T0 }) });
    fireEvent.change(editor, { target: { value: "Edited reply" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    await flush();
    expect(chat.api.editChannelMessage).toHaveBeenCalledWith("general", "r5", "Edited reply");
    expect(replies()[3]).toHaveTextContent("Edited reply");
    fireEvent.contextMenu(replies()[3]!);
    fireEvent.click(within(screen.getByRole("menu", { name: "Your message" })).getByRole("menuitem", { name: /^Delete message/ }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Delete/ }));
    await flush();
    expect(chat.api.deleteChannelMessage).toHaveBeenCalledWith("general", "r5");
  });

  it("loads earlier replies above the reader's place, with Showing N of M and no pager, and says Newest replies when scrolled up", async () => {
    const chat = threaded((w) => {
      const t = w.threads!.g1!;
      t.older = "cur-1";
      t.total = 62;
      t.earlier = [R(0, { text: "The first reply." })];
    });
    page({ chat });
    await flush();
    fireEvent.click(within(msgs()[0]!).getByTestId("chat-reply-count"));
    await flush();
    const region = within(panel()).getByRole("region", { name: "Replies, oldest first" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveTextContent("Showing 3 of 62");
    expect(within(panel()).queryByRole("navigation")).toBeNull();
    // Scrolled up: the button that returns to the newest reply, in the thread's own words.
    Object.defineProperty(region, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(region, "clientHeight", { configurable: true, value: 400 });
    region.scrollTop = 100;
    fireEvent.scroll(region);
    const jump = within(panel()).getByRole("button", { name: "Newest replies" });
    expect(jump).toHaveClass("pn-jump");
    fireEvent.click(jump);
    expect(region.scrollTop).toBe(2000);
    // Earlier messages asks for the page before the oldest and keeps the place: the scroll moves down by what was added.
    fireEvent.scroll(region);
    expect(within(panel()).queryByRole("button", { name: "Newest replies" })).toBeNull();
    Object.defineProperty(region, "scrollHeight", { configurable: true, value: 2000 });
    fireEvent.click(within(panel()).getByRole("button", { name: "Earlier messages" }));
    await flush();
    expect(chat.api.channelThread).toHaveBeenLastCalledWith("general", "g1", { before: "cur-1", limit: 50 });
    expect(replies()[0]).toHaveTextContent("The first reply.");
    expect(replies()).toHaveLength(4);
  });

  it("opens a pinned thread from the strip and from the Pinned view, with its reply count", async () => {
    const chat = threaded((w) => {
      const m = w.channels.general.messages[0]!;
      m.pinned = { byId: 2, byName: "Maya", at: T0 };
      w.pins = { "/channels/general": [{ messageId: "g1", byId: 2, byName: "Maya", at: T0 }] };
    });
    const p = page({ chat });
    await flush();
    const strip = within(thread()).getByTestId("chat-pin-strip");
    expect(strip).toHaveTextContent("Thread: Heads up: staging restarts at 17:00.");
    expect(strip).toHaveTextContent("3 replies");
    fireEvent.click(within(strip).getByTestId("chat-pin-open-thread"));
    await flush();
    expect(p.chat.api.channelThread).toHaveBeenCalledWith("general", "g1", expect.anything());
    expect(within(panel()).getByRole("tab", { name: "Thread" })).toHaveAttribute("aria-selected", "true");
    // The Pinned tab's row opens it too.
    fireEvent.click(within(panel()).getByRole("tab", { name: /^Pinned/ }));
    await flush();
    p.chat.api.channelThread.mockClear();
    fireEvent.click(within(panel()).getByTestId("chat-pin-open-thread"));
    await flush();
    expect(p.chat.api.channelThread).toHaveBeenCalledTimes(1);
    expect(within(panel()).getByRole("tab", { name: "Thread" })).toHaveAttribute("aria-selected", "true");
  });

  it("opens the thread of a root that a Direct Message's reply belongs to, through its own route, and lists the two parties as Members", async () => {
    const w = world();
    const root = w.dms["person:ed|s-notes"]!.messages[0]!;
    root.replyCount = 1;
    root.lastReplyAt = T0;
    w.threads = { n1: { root, replies: [dmsg("n2", NOTES, ME, "Done.", { threadOf: "n1", sentAt: T0 })] } };
    const p = page({ chat: fakeChat(w) });
    await flush();
    await open("d:dm:person:ed|s-notes");
    expect(within(thread()).getAllByTestId("chat-message")).toHaveLength(1);
    fireEvent.click(within(thread()).getByTestId("chat-reply-count"));
    await flush();
    expect(p.chat.api.dmThread).toHaveBeenCalledWith("person:ed", "s-notes", "n1", { before: null, limit: 50 });
    expect(replies()).toHaveLength(1);
    fireEvent.click(within(panel()).getByRole("tab", { name: /^Members/ }));
    expect(within(panel()).getAllByRole("listitem")).toHaveLength(2);
  });

  it("sends a Direct Message reply with threadOf", async () => {
    const w = world();
    const root = w.dms["person:ed|s-notes"]!.messages[0]!;
    root.replyCount = 1;
    w.threads = { n1: { root, replies: [dmsg("n2", NOTES, ME, "Done.", { threadOf: "n1", sentAt: T0 })] } };
    const p = page({ chat: fakeChat(w) });
    await flush();
    await open("d:dm:person:ed|s-notes");
    fireEvent.click(within(thread()).getByTestId("chat-reply-count"));
    await flush();
    const reply = within(panel()).getByRole("textbox", { name: "Reply in thread" });
    fireEvent.change(reply, { target: { value: "Thanks" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    await flush();
    expect(p.chat.api.sendDm).toHaveBeenCalledWith("person:ed", "s-notes", "Thanks", "n1");
    expect(replies()).toHaveLength(2);
  });

  it("opens a thread of a conversation of people through its own route", async () => {
    const w = world();
    const info: ConversationInfo = { id: "cnv_1", thread: "convo:cnv_1", members: [{ kind: "person", name: "Ed", you: true, addedBy: null, address: "Ed@console", sessionId: null }, { kind: "person", name: "Maya", you: false, addedBy: "Ed", address: "Maya@console", sessionId: null }], hasAgent: false, unread: 0, mentions: 0, messages: 1, lastAt: T0, adminReading: [] };
    w.overview.conversations = [info];
    const root: ConversationMessage = { id: "k1", author: { kind: "person", name: "Maya", you: false }, text: "Ship it?", createdAt: T0 - 60_000, editedAt: null, deletedAt: null, replyTo: null, canChange: false, changeWhy: null, deliveries: [], threadOf: null, replyCount: 1, lastReplyAt: T0 };
    w.convoMessages.cnv_1 = [root];
    w.threads = { k1: { root, replies: [{ ...root, id: "k2", text: "Yes.", threadOf: "k1", replyCount: 0, lastReplyAt: null }] } };
    const p = page({ chat: fakeChat(w) });
    await flush();
    await open("v:cnv_1");
    fireEvent.click(within(screen.getByTestId("chat-conversation")).getByTestId("chat-reply-count"));
    await flush();
    expect(p.chat.api.conversationThread).toHaveBeenCalledWith("cnv_1", "k1", { before: null, limit: 50 });
    expect(replies()).toHaveLength(1);
    const reply = within(panel()).getByRole("textbox", { name: "Reply in thread" });
    fireEvent.change(reply, { target: { value: "Agreed" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    await flush();
    expect(p.chat.api.sendConversation).toHaveBeenCalledWith("cnv_1", "Agreed", "k1");
  });

  it("opens the root's thread from a search hit that is a reply, with no jump", async () => {
    const w = world();
    w.threads = { g1: { root: { ...w.channels.general.messages[0]!, replyCount: 1 }, replies: [R(1)] } };
    w.found = { public: [{ id: "r1", audience: "public", thread: "public", at: T0 - 9 * 60_000, pinned: false, authorKind: "person", author: null, authorName: "Maya", text: "Reply number 1.", editedAt: null, threadOf: "g1" }] };
    const p = page({ chat: fakeChat(w) });
    await flush();
    const field = screen.getByRole("searchbox", { name: "Search all your chats" });
    fireEvent.change(field, { target: { value: "number" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    fireEvent.click(within(screen.getAllByTestId("chat-search-hit")[0]!).getByRole("button", { name: /^Open the conversation General/ }));
    await settle();
    expect(p.chat.api.channelThread).toHaveBeenCalledWith("general", "g1", expect.anything());
    expect(within(panel()).getByRole("tab", { name: "Thread" })).toHaveAttribute("aria-selected", "true");
    expect(replies()[0]).toHaveTextContent("Reply number 1.");
    expect(screen.getAllByRole("status").some((x) => /Opened the thread in General/.test(x.textContent ?? ""))).toBe(true);
  });

});
