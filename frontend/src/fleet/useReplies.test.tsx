// The replies of a thread (#1608): read through the audience's own route, only while a root is open, again on each chat signal (a new `rev`), with an Admin's group naming the person and an
// Admin's read of a group channel going through the read route. A thread the viewer cannot read answers 404, which the hook carries.
import { describe, it, expect, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { RespondError } from "./respondApi";
import type { ChannelMessage, ChatApi } from "./chatData";
import { Landing } from "./landing";
import { useReplies, type ReplySurface } from "./useChat";

const msg = (id: string, over: Partial<ChannelMessage> = {}): ChannelMessage => ({ id, authorKind: "person", authorName: "Maya", authorRef: "Maya", text: id, createdAt: 1, updatedAt: 1, replyTo: null, issue: null, project: null, milestone: null, mine: false, mentions: [], ...over });
const page = (replies: ChannelMessage[], over = {}) => ({ ok: true as const, channel: "general", root: msg("root", { replyCount: replies.length }), messages: replies, older: null, total: replies.length, ...over });

function setup(surface: ReplySurface | null, root: string | null, rev = 0) {
  const api = {
    channelThread: vi.fn(async () => page([msg("a"), msg("b")])),
    groupChannelThread: vi.fn(async () => page([msg("c")])),
    readGroupChannelThread: vi.fn(async () => page([msg("d")], { read: { channel: "docs", told: 3, empty: false, unreachable: false, sole: false } })),
    dmThread: vi.fn(),
    conversationThread: vi.fn(),
  };
  const landing = new Landing();
  const r = renderHook(({ rev }) => useReplies(api as unknown as ChatApi, surface, root, rev, landing), { initialProps: { rev } });
  return { api, ...r };
}

describe("useReplies", () => {
  it("reads nothing until a thread is open", async () => {
    const { api, result } = setup({ kind: "channel", id: "general", owner: null }, null);
    await act(async () => void (await Promise.resolve()));
    expect(api.channelThread).not.toHaveBeenCalled();
    expect(result.current.loaded).toBe(false);
  });

  it("reads the replies and the root, and again when the chat signal moves", async () => {
    const { api, result, rerender } = setup({ kind: "channel", id: "general", owner: null }, "root");
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(api.channelThread).toHaveBeenCalledWith("general", "root", { before: null, limit: 50 });
    expect(result.current.messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(result.current.root?.channel?.replyCount).toBe(2);
    api.channelThread.mockResolvedValueOnce(page([msg("a"), msg("b"), msg("c3")]));
    rerender({ rev: 1 });
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(["a", "b", "c3"]));
    expect(result.current.total).toBe(3);
  });

  it("names the person whose group an Admin reads", async () => {
    const { api, result } = setup({ kind: "channel", id: "group", owner: "Maya" }, "root");
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(api.channelThread).toHaveBeenCalledWith("group", "root", { before: null, limit: 50, owner: "Maya" });
  });

  it("reads a group channel through the member's route, and an Admin's read through the read route with the note of who was told", async () => {
    const m = setup({ kind: "gch", id: 7, asAdmin: false }, "root");
    await waitFor(() => expect(m.result.current.loaded).toBe(true));
    expect(m.api.groupChannelThread).toHaveBeenCalledWith(7, "root", { before: null, limit: 50 });
    expect(m.api.readGroupChannelThread).not.toHaveBeenCalled();
    const a = setup({ kind: "gch", id: 7, asAdmin: true }, "root");
    await waitFor(() => expect(a.result.current.loaded).toBe(true));
    expect(a.api.readGroupChannelThread).toHaveBeenCalledWith(7, "root", { before: null, limit: 50 });
    expect(a.result.current.read?.told).toBe(3);
  });

  it("carries a 404 for a thread of a place the viewer cannot read, and shows nothing of it", async () => {
    const api = { channelThread: vi.fn().mockRejectedValue(new RespondError(404, { ok: false, error: "There is no such message to start a thread on in this place." })) };
    const { result } = renderHook(() => useReplies(api as unknown as ChatApi, { kind: "channel", id: "general", owner: null }, "gone", 0, new Landing()));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.error?.status).toBe(404);
    expect(result.current.messages).toEqual([]);
    expect(result.current.root).toBeNull();
  });
});
