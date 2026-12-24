// #1296: an Admin's open conversation says every 15 seconds that it is still being read, only once a read has landed, and the people in it see the reading by the
// server's clock, never the page's. The notice and its keep-alive are the guardrail for an Admin read (PROJECT.md, "An Admin never reads in silence"), so they are held here.
// #1346: a conversation of people is drawn by the one thread of Chat, so these run through the Chat page, as every other thread's do.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, cleanup, fireEvent, within } from "@testing-library/react";
import { ChatPage } from "./Chat";
import { RespondError } from "./respondApi";
import type { ChatApi, ConversationInfo, ConversationMessage } from "./chatData";
import type { RespondMe } from "./types";

const ID = "cnv_1";
const T0 = new Date(2026, 9, 12, 14, 30).getTime();
type Reading = { admin: string; since: number; until: number };

const ROOT: RespondMe = { enabled: true, signedIn: true, name: "Root", id: null, admin: true };
const ED: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };

const info = (reading: Reading[]): ConversationInfo => ({
  id: ID,
  thread: `convo:${ID}`,
  members: [
    { kind: "person", name: "Ed", you: true, addedBy: null, address: "Ed@console", sessionId: null },
    { kind: "agent", name: "api", you: false, addedBy: "Ed", address: null, sessionId: "s1" },
  ],
  hasAgent: true,
  unread: 0,
  mentions: 0,
  messages: 1,
  lastAt: T0,
  adminReading: reading,
});

const msg: ConversationMessage = { id: "m1", author: { kind: "person", name: "Ed", you: true }, text: "hi", createdAt: T0, editedAt: null, deletedAt: null, replyTo: null, canChange: false, changeWhy: null, deliveries: [] };

/** The Chat page of `me`, with the conversation read as `read` answers (the usual page by default). An Admin reads as Maya, whose overview lists the conversation. */
function setup(admin: boolean, reading: Reading[], now: number, serverNow: number, read?: () => Promise<unknown>) {
  const conversationMessages = vi.fn(read ?? (async () => ({ ok: true as const, conversation: info(reading), messages: [msg], older: null, total: 1, adminReads: [] })));
  const settings = { maxChars: 20000, perMinute: 6, retainDays: 30, graceHours: 24, everyone: false };
  const base = { enabled: true, serverTime: serverNow, settings, channels: [], directs: [], agents: [], people: [{ name: "Ed", you: !admin }, { name: "Maya", you: false }] };
  const own = { ...base, me: admin ? { id: null, name: "Root", admin: true, person: false } : { id: 1, name: "Ed", admin: false, person: true }, conversations: admin ? [] : [info(reading)] };
  const asMaya = { ...base, me: { id: null, name: "Root", admin: true, person: false }, conversations: [info(reading)] };
  const api = {
    overview: vi.fn(async (owner?: string | null) => structuredClone(owner ? asMaya : own)),
    groupChannels: vi.fn(async () => ({ ok: true as const, channels: [], others: [] })),
    channelMessages: vi.fn(async () => ({ ok: true as const, channel: "general", messages: [], older: null, total: 0 })),
    addresses: vi.fn(async () => ({ ok: true as const, addresses: [] })),
    pinStrip: vi.fn(async () => ({ ok: true as const, items: [], total: 0 })),
    pins: vi.fn(async () => ({ ok: true as const, items: [], total: 0, page: 1, size: 10 })),
    concluded: vi.fn(async () => ({ ok: true as const, concluded: [] })),
    conversationMessages,
    readingConversation: vi.fn(async () => ({ ok: true as const })),
    markRead: vi.fn(async () => ({})),
  };
  const props = { me: admin ? ROOT : ED, peersOn: true, sessions: {}, rev: 0, api: api as unknown as ChatApi, now, concluded: { items: [], dismiss: async () => null } };
  return { api, props };
}

const settle = (ms = 50) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** The Admin chooses Maya under Read as an Admin and opens her conversation. */
async function readAsMaya() {
  await settle();
  fireEvent.change(screen.getByTestId("chat-read-as"), { target: { value: "Maya" } });
  await settle();
  fireEvent.click(screen.getByTestId(`chat-row-v:${ID}`).querySelector(".ch-row")!);
  await settle();
}

/** The person opens the conversation from the list. */
async function openOwn() {
  await settle();
  fireEvent.click(screen.getByTestId(`chat-row-v:${ID}`).querySelector(".ch-row")!);
  await settle();
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("an Admin's open conversation", () => {
  it("says it is read as an Admin, and pings every 15 seconds from the first read that landed", async () => {
    vi.useFakeTimers();
    const { api, props } = setup(true, [], T0, T0);
    render(<ChatPage {...props} />);
    await readAsMaya();
    expect(screen.getByText(/as an Admin. You cannot send here./)).toBeInTheDocument();
    expect(api.readingConversation).not.toHaveBeenCalled();
    await settle(15_000);
    expect(api.readingConversation).toHaveBeenCalledTimes(1);
    expect(api.readingConversation).toHaveBeenCalledWith(ID);
    await settle(15_000);
    expect(api.readingConversation).toHaveBeenCalledTimes(2);
  });

  it("does not ping while the first read has not landed, or when it failed", async () => {
    vi.useFakeTimers();
    const hung = setup(true, [], T0, T0, () => new Promise(() => undefined));
    render(<ChatPage {...hung.props} />);
    await readAsMaya();
    await settle(40_000);
    expect(hung.api.readingConversation).not.toHaveBeenCalled();
    cleanup();
    const failed = setup(true, [], T0, T0, async () => {
      throw new RespondError(500, { ok: false, error: "the store is busy" });
    });
    render(<ChatPage {...failed.props} />);
    await readAsMaya();
    await settle(40_000);
    expect(failed.api.readingConversation).not.toHaveBeenCalled();
  });

  it("shows the person the Admin reading by the server's clock: a page clock far ahead keeps it, a server clock past its end hides it", async () => {
    vi.useFakeTimers();
    const live = [{ admin: "Root", since: T0, until: T0 + 30_000 }];
    const shown = setup(false, live, T0 + 1000, T0 + 10_000);
    render(<ChatPage {...shown.props} />);
    await openOwn();
    expect(within(screen.getByTestId("chat-conversation")).getByTestId("chat-tag-reading")).toBeInTheDocument();
    cleanup();
    const pageAhead = setup(false, live, T0 + 999_000, T0 + 10_000);
    render(<ChatPage {...pageAhead.props} />);
    await openOwn();
    expect(within(screen.getByTestId("chat-conversation")).getByTestId("chat-tag-reading")).toBeInTheDocument();
    cleanup();
    const ended = setup(false, live, T0 + 1000, T0 + 40_000);
    render(<ChatPage {...ended.props} />);
    await openOwn();
    expect(within(screen.getByTestId("chat-conversation")).queryByTestId("chat-tag-reading")).toBeNull();
  });
});
