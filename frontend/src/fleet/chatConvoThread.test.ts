// #1346: the adapter that lets the one thread draw a conversation of people. A message that did not change keeps its wrapper, so a memoized row is not drawn again (#1311),
// but the session id of an agent author comes from the conversation's members as they are now, so a menu on the message never targets an agent that has gone.
import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useConvoThread } from "./useChat";
import type { ConversationInfo, ConversationMessage } from "./chatData";
import type { ConversationRead } from "./useChat";

const T0 = new Date(2026, 9, 12, 14, 30).getTime();

const agentMember = (sessionId: string | null): ConversationInfo["members"][number] => ({ kind: "agent", name: "builder", you: false, addedBy: "Ed", address: "builder@console", sessionId });
const infoWith = (sessionId: string | null): ConversationInfo => ({
  id: "cnv_1",
  thread: "convo:cnv_1",
  members: [{ kind: "person", name: "Ed", you: true, addedBy: null, address: "Ed@console", sessionId: null }, agentMember(sessionId)],
  hasAgent: true,
  unread: 0,
  mentions: 0,
  messages: 2,
  lastAt: T0,
  adminReading: [],
});
const message = (id: string, author: ConversationMessage["author"]): ConversationMessage => ({
  id,
  author,
  text: `text ${id}`,
  createdAt: T0,
  editedAt: null,
  deletedAt: null,
  replyTo: null,
  canChange: false,
  changeWhy: null,
  deliveries: [],
});
const read = (info: ConversationInfo, messages: ConversationMessage[]): ConversationRead => ({
  info,
  messages,
  total: messages.length,
  older: null,
  reads: [],
  loaded: true,
  error: null,
  loadingEarlier: false,
  loadEarlier: async () => {},
  reload: async () => {},
  patch: () => {},
});

describe("useConvoThread keeps a held wrapper only while its agent's session id is current (#1346)", () => {
  const agentSays = message("m1", { kind: "agent", name: "builder", you: false });
  const personSays = message("m2", { kind: "person", name: "Ed", you: true });

  it("keeps the same wrapper for a message when nothing about it changed, and has no session id for a person", () => {
    const first = renderHook((r: ConversationRead) => useConvoThread(r), { initialProps: read(infoWith("s-1"), [agentSays, personSays]) });
    const before = first.result.current.messages;
    expect(before.map((m) => m.convoRef)).toEqual(["s-1", null]);
    first.rerender(read(infoWith("s-1"), [agentSays, personSays]));
    expect(first.result.current.messages[0]).toBe(before[0]);
    expect(first.result.current.messages[1]).toBe(before[1]);
  });

  it("names the agent's new session id after it changes, and none after the agent leaves", () => {
    const view = renderHook((r: ConversationRead) => useConvoThread(r), { initialProps: read(infoWith("s-1"), [agentSays]) });
    expect(view.result.current.messages[0].convoRef).toBe("s-1");
    view.rerender(read(infoWith("s-2"), [agentSays]));
    expect(view.result.current.messages[0].convoRef).toBe("s-2");
    view.rerender(read({ ...infoWith("s-2"), members: [infoWith("s-2").members[0]] }, [agentSays]));
    expect(view.result.current.messages[0].convoRef).toBeNull();
  });
});
