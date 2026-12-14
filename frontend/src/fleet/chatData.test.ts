// Chat's words and small rules (#1034): the tags, the delivery lines, the `@` query and the message parts, without drawing.
import { describe, it, expect, vi, afterEach } from "vitest";
import { RespondError } from "./respondApi";
import {
  type AdminReadKind,
  addressMatches,
  chatApi,
  groupChannelAddresses,
  groupChannelLineWords,
  groupChannelSub,
  goneRecordParts,
  isActRecord,
  type GroupChannelInfo,
  type GroupChannelLine,
  adminPauseOf,
  adminWho,
  liveReaders,
  onDay,
  orderPeople,
  peopleSort,
  PEOPLE_PER_PAGE,
  readersLine,
  readersStops,
  readersTip,
  recordLine,
  channelDelivery,
  channelTag,
  crossLine,
  crossNote,
  crossOff,
  whoWord,
  type Cross,
  dmDelivery,
  dmKey,
  dmName,
  dmTag,
  mentionChip,
  mentionQuery,
  plain,
  messageParts,
  authorKey,
  continuesRun,
  dayLabel,
  RUN_MS,
  sameDay,
  stamp,
  type Address,
  type ChannelMessage,
  type ChatChannel,
  type DirectInfo,
  type DirectMessage,
  type Party,
} from "./chatData";

const agent = (sessionId: string, name: string, over: Partial<Party> = {}): Party => ({ sessionId, name, machine: "ed-mbp", reporterKey: "k", kind: "agent", live: true, status: "running", ...over });
const person: Party = { sessionId: "person:ed", name: "Ed", machine: "", reporterKey: "", kind: "person", live: true, status: null };
const dm = (a: Party, b: Party, over: Partial<DirectInfo> = {}): DirectInfo => ({
  thread: "dm:x",
  a,
  b,
  owner: "Ed",
  messages: 3,
  lastAt: 1,
  state: "active",
  paused: false,
  canSend: { aToB: true, bToA: true },
  roundTrips: { used: 0, cap: 10 },
  ended: [],
  unread: 0,
  mentions: 0,
  hiddenAt: null,
  ...over,
});
const chan = (over: Partial<ChatChannel> = {}): ChatChannel => ({
  id: "general",
  kind: "public",
  name: "General",
  description: "",
  link: null,
  openedBy: null,
  thread: "public",
  unread: 0,
  mentions: 0,
  messages: 1,
  paused: false,
  pausedForEveryone: false,
  disconnected: false,
  can: { pause: true, pauseEveryone: false, disconnect: true, removeAll: false, editDescription: false, removeChannel: false },
  ...over,
});
const cm = (over: Partial<ChannelMessage> = {}): ChannelMessage => ({
  id: "c1",
  authorKind: "person",
  authorName: "Ed",
  authorRef: "Ed",
  text: "hi",
  createdAt: 1,
  updatedAt: 1,
  replyTo: null,
  issue: null,
  project: null,
  milestone: null,
  mine: true,
  mentions: [],
  ...over,
});
const dmsg = (over: Partial<DirectMessage> = {}): DirectMessage => ({
  id: "m1",
  author: "agent",
  from: { kind: "agent", sessionId: "s1", name: "dash", machine: "ed-mbp" },
  to: [{ sessionId: "s2", name: "Tester", machine: "ci", state: "delivered", why: null }],
  text: "x",
  sentAt: 1,
  state: "delivered",
  stateAt: 1,
  why: null,
  approved: false,
  ...over,
});

describe("a Direct Message's key and name", () => {
  it("is the server's thread value, so an own conversation and another person's with the same agent are different rows (#1051)", () => {
    const own = dm(person, agent("s2", "infra"), { thread: "dm:person:ed|s2" });
    const maya = dm({ ...person, sessionId: "person:maya", name: "Maya" }, agent("s2", "infra"), { thread: "dm:person:maya|s2" });
    expect(dmKey(own)).toBe("dm:person:ed|s2");
    expect(dmKey(maya)).toBe("dm:person:maya|s2");
    expect(dmKey(own)).not.toBe(dmKey(maya));
    expect(dmKey(dm(agent("s9", "b"), agent("s1", "a"), { thread: "dm:s1|s9" }))).toBe("dm:s1|s9");
  });
  it("names an agent's conversation with you by the agent and two agents by both", () => {
    expect(dmName(dm(person, agent("s2", "infra-notes")))).toBe("infra-notes");
    expect(dmName(dm(agent("s1", "claude-dashboard"), agent("s2", "Tester")))).toBe("claude-dashboard, Tester");
  });
});

describe("the order of People and agents (#1272)", () => {
  const meP = { ...person };
  it("is ten to a page", () => {
    expect(PEOPLE_PER_PAGE).toBe(10);
  });
  it("finds the last message and the unread count in the Direct Messages with that agent, and needs a running agent without any", () => {
    const ds = [
      dm(meP, agent("s2", "infra"), { lastAt: 50, unread: 0, mentions: 0 }),
      dm(agent("s1", "dash"), agent("s2", "infra"), { lastAt: 90, unread: 2, mentions: 1 }),
      dm(meP, agent("s3", "other"), { lastAt: 70 }),
    ];
    expect(peopleSort(ds, (p) => p.sessionId === "s2", null)).toEqual({ needs: true, last: 90 });
    expect(peopleSort(ds, (p) => p.sessionId === "s3", null)).toEqual({ needs: false, last: 70 });
    expect(peopleSort(ds, (p) => p.sessionId === "s3", "running")).toEqual({ needs: true, last: 70 });
    expect(peopleSort(ds, (p) => p.sessionId === "nobody", null)).toEqual({ needs: false, last: 0 });
  });
  it("counts an agent that is running, delegating or waiting for you as needing the person, and one that is done, idle on background work or stale as not (#1338)", () => {
    const ds = [dm(meP, agent("s3", "other"), { lastAt: 70 })];
    const needs = (state: Parameters<typeof peopleSort>[2]) => peopleSort(ds, (p) => p.sessionId === "s3", state).needs;
    for (const s of ["running", "deleg", "waiting"] as const) expect(needs(s), s).toBe(true);
    for (const s of ["done", "bg", "stale"] as const) expect(needs(s), s).toBe(false);
    const unread = [dm(meP, agent("s3", "other"), { lastAt: 70, unread: 1 })];
    expect(peopleSort(unread, (p) => p.sessionId === "s3", "done").needs).toBe(true);
  });
  it("puts rows that need the person first, then the newest last message, then the name, and leaves its input alone", () => {
    const rows = [
      { key: "a", name: "Zed", needs: false, last: 5 },
      { key: "b", name: "Ann", needs: false, last: 5 },
      { key: "c", name: "Old", needs: true, last: 1 },
      { key: "d", name: "New", needs: false, last: 9 },
    ];
    const before = rows.map((r) => r.key).join("");
    expect(orderPeople(rows).map((r) => r.key).join("")).toBe("cdba");
    expect(rows.map((r) => r.key).join("")).toBe(before);
  });
});

describe("the state tags", () => {
  it("says Paused for a channel, and for everyone when an Admin paused General", () => {
    expect(channelTag(chan())).toBeNull();
    expect(channelTag(chan({ paused: true }))).toEqual({ icon: "pause", text: "Paused", warn: true });
    expect(channelTag(chan({ paused: true, pausedForEveryone: true }))?.text).toBe("Paused for everyone");
    expect(channelTag(chan({ disconnected: true }))?.text).toBe("Your agents are disconnected");
  });
  it("tells a conversation's link state, ended agents and approvals in words", () => {
    expect(dmTag(dm(agent("a", "A"), agent("b", "B")))).toBeNull();
    expect(dmTag(dm(agent("a", "A"), agent("b", "B"), { paused: true, state: "paused" }))?.text).toBe("Paused");
    expect(dmTag(dm(agent("a", "A"), agent("b", "B"), { state: "waiting" }))).toEqual({ icon: "clock", text: "Waiting for approval", warn: true });
    expect(dmTag(dm(agent("a", "A"), agent("b", "B"), { canSend: { aToB: false, bToA: false } }))?.text).toBe("Link removed");
    expect(dmTag(dm(person, agent("b", "B"), { canSend: { aToB: false, bToA: false } }))).toBeNull();
    expect(dmTag(dm(agent("a", "A"), agent("b", "B"), { ended: ["A", "B"] }))?.text).toBe("A and B ended");
  });
});

describe("the delivery line of a channel message", () => {
  it("is plain Posted for a message between people, with no line about agents (#1270)", () => {
    expect(channelDelivery(cm({ mine: false }))).toEqual({ icon: "ok", text: "Posted", wait: false });
    expect(channelDelivery(cm())).toEqual({ icon: "ok", text: "Posted", wait: false });
  });
  it("names who gets it when their turn ends, who is notified, what is held and what was not delivered with the reason", () => {
    const m = (state: ChannelMessage["mentions"][number]["state"], typed: string, why: string | null = null) => ({ typed, sessionId: "s", state, why, stateAt: 1 });
    expect(channelDelivery(cm({ mentions: [{ ...m("done", "Maya@console", "notified"), sessionId: null }] })).text).toBe("Posted. Maya was notified.");
    expect(channelDelivery(cm({ mentions: [m("waiting", "Tester@ci"), m("waiting", "dash@mbp")] }))).toEqual({
      icon: "queue",
      text: "Waiting: Tester and dash get this when their current turn ends.",
      wait: true,
    });
    expect(channelDelivery(cm({ mentions: [m("held", "Tester@ci", "My group is paused")] }))).toEqual({ icon: "pause", text: "Held: My group is paused. It goes when the channel resumes.", wait: true });
    expect(channelDelivery(cm({ mentions: [m("not-delivered", "Tester@ci", "it refused")] }))).toEqual({ icon: "no", text: "Not delivered to Tester: it refused.", wait: false });
    expect(channelDelivery(cm({ mentions: [m("not-delivered", "Tester@ci", "it refused.")] })).text).toBe("Not delivered to Tester: it refused.");
    expect(channelDelivery(cm({ mentions: [m("dropped", "Tester@ci", "the agent ended")] })).text).toBe("Not delivered to Tester: the agent ended.");
    expect(channelDelivery(cm({ mentions: [m("working", "Tester@ci")] })).text).toBe("Posted. Tester is working on it.");
  });
});

describe("a mention's state chip", () => {
  const m = (state: ChannelMessage["mentions"][number]["state"], why: string | null = null) => ({ typed: "Tester@ci", sessionId: "s", state, why, stateAt: 1 });
  it("shows the address and the state word only: the reason is on the delivery line, so it is not said twice", () => {
    expect(mentionChip(m("waiting"))).toEqual({ kind: "wait", state: "waiting", text: "Tester@ci waiting" });
    expect(mentionChip(m("working"))).toEqual({ kind: "run", state: "running", text: "Tester@ci working" });
    expect(mentionChip(m("done"))).toEqual({ kind: "done", state: "done", text: "Tester@ci done" });
    expect(mentionChip(m("held", "My group is paused"))).toEqual({ kind: "wait", state: "waiting", text: "Tester@ci held" });
    expect(mentionChip(m("not-delivered", "it refused")).text).toBe("Tester@ci not delivered");
    expect(mentionChip(m("dropped", "it ended")).text).toBe("Tester@ci dropped");
    expect(mentionChip(m("waiting", "later")).text).toBe("Tester@ci waiting");
  });
});

describe("the delivery line of a Direct Message", () => {
  it("says Delivered with the time, and who approved it", () => {
    expect(dmDelivery(dmsg(), false, "Ed", () => "13:52").text).toBe("Delivered at 13:52.");
    expect(dmDelivery(dmsg({ approved: true }), false, "Ed", () => "13:52").text).toBe("Delivered at 13:52, after Ed approved it.");
  });
  it("says Waiting for a working agent, Held on a paused link, and Waiting for approval with where", () => {
    expect(dmDelivery(dmsg({ state: "queued" }), false, "Ed", () => "x")).toEqual({ icon: "queue", text: "Waiting: Tester is working. It gets this when its turn ends.", wait: true });
    expect(dmDelivery(dmsg({ state: "ready" }), true, "Ed", () => "13:21").text).toBe("Held: Ed paused this link. It goes when the link resumes.");
    expect(dmDelivery(dmsg({ state: "approval" }), false, "Ed", () => "x").text).toBe("Waiting for Ed to approve it, in My reporters or in a session on ci.");
  });
  it("says Not delivered with the reason for a dropped or declined message", () => {
    expect(dmDelivery(dmsg({ state: "declined" }), false, "Ed", () => "13:00")).toEqual({ icon: "no", text: "Declined at 13:00. It was not delivered.", wait: false });
    expect(dmDelivery(dmsg({ state: "dropped", why: "receiver-ended" }), false, "Ed", () => "13:00").text).toMatch(/^Dropped at 13:00: .* It was not delivered\.$/);
  });
});

describe("the @ query", () => {
  it("finds the word being typed after an @, with spaces allowed, and nothing in the middle of a word", () => {
    expect(mentionQuery("hello @Te", 9)).toEqual({ from: 6, to: 9, q: "Te" });
    expect(mentionQuery("@my agent@ma", 12)).toEqual({ from: 0, to: 12, q: "my agent@ma" });
    expect(mentionQuery("mail me@home", 12)).toBeNull();
    expect(mentionQuery("no at here", 5)).toBeNull();
    expect(mentionQuery("done @a\nnew line", 16)).toBeNull();
  });
  it("queries from the @ the caret is in, not the first @ of the draft (#1343)", () => {
    // A second @ after a picked address opens a fresh query, with the address already typed left out of it.
    expect(mentionQuery("@Lower Left@mbp @", 17)).toEqual({ from: 16, to: 17, q: "" });
    expect(mentionQuery("hi @a@m @", 9)).toEqual({ from: 8, to: 9, q: "" });
    // Five in a row.
    const five = "@a@m @b@m @c@m @d@m @";
    expect(mentionQuery(five, five.length)).toEqual({ from: five.length - 1, to: five.length, q: "" });
    // A name with spaces still narrows, after earlier addresses.
    expect(mentionQuery("@a@m @My Ag", 11)).toEqual({ from: 5, to: 11, q: "My Ag" });
    // A caret in the middle: the @ before it, and only the text up to the caret.
    expect(mentionQuery("@a@m @Te and @b@m", 8)).toEqual({ from: 5, to: 8, q: "Te" });
    expect(mentionQuery("@a@m @Te and @b@m", 3)).toEqual({ from: 0, to: 3, q: "a@" });
    // A new line starts afresh.
    expect(mentionQuery("@a@m\n@b", 7)).toEqual({ from: 5, to: 7, q: "b" });
    expect(mentionQuery("no at here", 5)).toBeNull();
  });
  const book: Address[] = [
    { typed: "My Agent@mbp", label: "Orchestrator", role: "orchestrator", sessionId: "s1" },
    { typed: "Tester@ci-1", label: "Orchestrator", role: "orchestrator", sessionId: "s2" },
    { typed: "Tester@ci-2", label: "Orchestrator", role: "orchestrator", sessionId: "s3" },
    { typed: "Maya@console", label: "Person", role: "person", sessionId: null },
  ];
  it("keeps every address that starts with what is typed, folded, so same-named agents at two places both stay", () => {
    expect(addressMatches(book, "").length).toBe(4);
    expect(addressMatches(book, "tes").map((a) => a.typed)).toEqual(["Tester@ci-1", "Tester@ci-2"]);
    expect(addressMatches(book, "my a").map((a) => a.typed)).toEqual(["My Agent@mbp"]);
    expect(addressMatches(book, "zzz")).toEqual([]);
  });
});

describe("a message's text parts", () => {
  it("splits a redaction marker and mentions out, and keeps everything else as plain text", () => {
    expect(messageParts("see @Tester@ci and [redacted] <b>x</b>")).toEqual([
      { kind: "text", text: "see " },
      { kind: "mention", text: "@Tester@ci" },
      { kind: "text", text: " and " },
      { kind: "redacted", text: "[redacted]" },
      { kind: "text", text: " <b>x</b>" },
    ]);
    expect(messageParts("@group and @everyone").filter((p) => p.kind === "mention").map((p) => p.text)).toEqual(["@group", "@everyone"]);
  });
});

describe("a message's fenced and inline code (#1232)", () => {
  const F = "```";
  it("has no parts for an empty message", () => {
    expect(messageParts("")).toEqual([]);
  });
  it("draws a fenced block as one code part, with its language word", () => {
    expect(messageParts(`run:\n${F}sh\nnpm test\n${F}\ndone`)).toEqual([
      { kind: "text", text: "run:\n" },
      { kind: "code", text: "npm test", lang: "sh" },
      { kind: "text", text: "\ndone" },
    ]);
  });
  it("has no language key when the fence names none, and keeps a block's inner lines", () => {
    expect(messageParts(`${F}\na\n  b\n${F}`)).toEqual([{ kind: "code", text: "a\n  b" }]);
  });
  it("finds two blocks", () => {
    const parts = messageParts(`${F}a\n1\n${F} and ${F}\n2\n${F}`);
    expect(parts.filter((p) => p.kind === "code").map((p) => p.text)).toEqual(["1", "2"]);
  });
  it("leaves a fence that is never closed, or has nothing in it, as plain text", () => {
    expect(messageParts(`${F}sh\nnpm test`)).toEqual([{ kind: "text", text: `${F}sh\nnpm test` }]);
    expect(messageParts(`${F}\n${F}`).every((p) => p.kind === "text")).toBe(true);
  });
  it("keeps backticks inside a block as text, and never reads a mention or HTML in it", () => {
    expect(messageParts(`${F}\nuse \`x\` and \`\`y\`\` @group <b>z</b>\n${F}`)).toEqual([{ kind: "code", text: "use `x` and ``y`` @group <b>z</b>" }]);
  });
  it("draws a run between single backticks as inline code, and a mention outside it still as a mention", () => {
    expect(messageParts("try `npm test` with @group")).toEqual([
      { kind: "text", text: "try " },
      { kind: "inline", text: "npm test" },
      { kind: "text", text: " with " },
      { kind: "mention", text: "@group" },
    ]);
    expect(messageParts("a lone ` stays")).toEqual([{ kind: "text", text: "a lone ` stays" }]);
  });
});

describe("runs, days and the author of a message (#1232)", () => {
  const T = new Date(2026, 10, 19, 12, 0, 0).getTime();
  const min = 60_000;
  const rows = (...r: [string | null, number][]) => r.map(([author, at]) => ({ author, at }));
  it("starts a run at the first message and continues it for the same author within five minutes", () => {
    expect(continuesRun(rows(["a", T], ["a", T + min], ["a", T + 2 * min]))).toEqual([false, true, true]);
  });
  it("breaks at exactly more than five minutes, not at five", () => {
    expect(continuesRun(rows(["a", T], ["a", T + RUN_MS]))).toEqual([false, true]);
    expect(continuesRun(rows(["a", T], ["a", T + RUN_MS + 1]))).toEqual([false, false]);
  });
  it("breaks at midnight even inside five minutes", () => {
    const late = new Date(2026, 10, 19, 23, 58).getTime();
    expect(continuesRun(rows(["a", late], ["a", late + 3 * min]))).toEqual([false, false]);
  });
  it("breaks at a record line, a divider or the New line (a row with no author)", () => {
    expect(continuesRun(rows(["a", T], [null, T + min], ["a", T + 2 * min]))).toEqual([false, false, false]);
  });
  it("breaks when the author changes, and an alternation of two authors never continues", () => {
    expect(continuesRun(rows(["a", T], ["b", T + min], ["a", T + 2 * min], ["b", T + 3 * min]))).toEqual([false, false, false, false]);
  });
  it("treats your own messages as one author and a time that runs backwards as a new run", () => {
    expect(continuesRun(rows(["me", T], ["me", T + min]))).toEqual([false, true]);
    expect(continuesRun(rows(["me", T], ["me", T - min]))).toEqual([false, false]);
  });
  it("keys a channel message by you, the person's name or the agent's session, and a direct message the same way", () => {
    const base = { id: "1", text: "x", createdAt: 0, updatedAt: 0, replyTo: null, issue: null, project: null, milestone: null, mentions: [], authorRef: "s1", authorName: "Ed", authorKind: "person" as const, mine: false };
    expect(authorKey({ channel: { ...base, mine: true }, direct: null })).toBe("me");
    expect(authorKey({ channel: base, direct: null })).toBe("person:ed");
    expect(authorKey({ channel: { ...base, authorKind: "orchestrator" }, direct: null })).toBe("agent:s1:Ed");
    const d = (from: DirectMessage["from"]) => ({ channel: null, direct: { from } as DirectMessage });
    expect(authorKey(d({ kind: "person", sessionId: null, name: "Ed", machine: "" }))).toBe("person:ed");
    expect(authorKey(d({ kind: "agent", sessionId: "s2", name: "api", machine: "" }))).toBe("agent:s2:api");
    expect(authorKey(d({ kind: "agent", sessionId: null, name: "api", machine: "" }))).toBe("agent::api");
  });
  it("names a day Today, Yesterday, or the date, with the year only when it is another", () => {
    expect(sameDay(T, T + 5 * min)).toBe(true);
    expect(dayLabel(T, T)).toBe("Today");
    expect(dayLabel(T - 86_400_000, T)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 10, 6, 9).getTime(), T)).toBe("Nov 6");
    expect(dayLabel(new Date(2025, 10, 6, 9).getTime(), T)).toBe("Nov 6, 2025");
  });
});

describe("a message's time", () => {
  it("is the clock time today and the weekday with it on any other day", () => {
    const noon = new Date(2026, 9, 12, 12, 0).getTime();
    expect(stamp(new Date(2026, 9, 12, 9, 5).getTime(), noon)).toBe("09:05");
    expect(stamp(new Date(2026, 9, 9, 13, 52).getTime(), noon)).toBe("Fri 13:52");
  });
});

const cross = (over: Partial<Cross> = {}): Cross => ({ person: "Maya", owner: "Ed", link: "open", viewerIs: "sender", ...over });

describe("a conversation across owners", () => {
  it("names the two people and the agent in one line", () => {
    expect(crossLine(cross(), "claude-dashboard")).toBe("Maya (a person using Chat) writes to Ed's agent claude-dashboard. Only Maya, Ed and an Admin can read this.");
  });
  it("names who paused a link, by the role the server gives", () => {
    expect(whoWord(cross(), "sender")).toBe("Maya");
    expect(whoWord(cross(), "owner")).toBe("Ed");
    expect(whoWord(cross(), "admin")).toBe("an Admin");
  });
  it("turns the box off for a removed link, a paused one (with who and whether the viewer can resume) and a viewer who is not the sender", () => {
    expect(crossOff(cross({ link: "removed" }))).toEqual({ word: "Link removed", why: "The link was removed, so nothing can be sent. Only Ed can open it again." });
    expect(crossOff(cross({ link: "removed", viewerIs: "owner" }))?.why).toBe("The link was removed, so nothing can be sent. Choose Allow again in the menu to open it.");
    expect(crossOff(cross({ link: "paused", pausedBy: "owner", canResume: false }))).toEqual({ word: "Paused", why: "Paused by Ed: messages are held. Only Ed can resume it." });
    expect(crossOff(cross({ link: "paused", pausedBy: "sender", canResume: true }))?.why).toBe("Paused by Maya: messages are held. Resume the link from the menu to send.");
    expect(crossOff(cross({ link: "paused" }))?.why).toBe("Paused: messages are held. Resume the link from the menu to send.");
    expect(crossOff(cross({ link: "paused", pausedBy: "admin", canResume: false }))?.why).toBe("Paused by an Admin: messages are held. Only an Admin can resume it.");
    expect(crossOff(cross({ viewerIs: "owner" }))).toEqual({ word: "Read only", why: "Only Maya writes in this conversation. You can pause or remove its link from the menu." });
    expect(crossOff(cross({ viewerIs: "admin", link: "none" }))?.why).toBe("Only Maya writes in this conversation. An Admin can pause or remove its link from the menu.");
    expect(crossOff(cross())).toBeNull();
    expect(crossOff(cross({ link: "waiting" }))).toBeNull();
  });
  it("says in the note that a message waits for the owner, and nothing when the link is open", () => {
    expect(crossNote(cross({ link: "waiting" }))).toBe("Waiting for Ed to approve your message. It is delivered once Ed allows it.");
    expect(crossNote(cross())).toBeNull();
    expect(crossNote(cross({ link: "waiting", viewerIs: "owner" }))).toBeNull();
  });
  it("tags the row by the link's state", () => {
    const row = (link: Cross["link"]) => dmTag(dm(person, agent("b", "B"), { cross: cross({ link }) }))?.text ?? null;
    expect(row("removed")).toBe("Link removed");
    expect(row("paused")).toBe("Paused");
    expect(row("waiting")).toBe("Waiting for approval");
    expect(row("open")).toBeNull();
  });
  it("says Waiting for the owner, Declined and Dropped with the server's reason", () => {
    expect(dmDelivery(dmsg({ state: "approval", waitingFor: "Ed" }), false, "Ed", () => "x", true).text).toBe("Waiting for Ed to approve it.");
    expect(dmDelivery(dmsg({ state: "declined", reason: "Ed declined it." }), false, "Ed", () => "13:00", true).text).toBe("Declined at 13:00: Ed declined it. It was not delivered.");
    expect(dmDelivery(dmsg({ state: "dropped", why: "link-removed", reason: "Ed removed the link." }), false, "Ed", () => "13:00", true).text).toBe("Dropped at 13:00: Ed removed the link. It was not delivered.");
  });
});

describe("an Admin reading (#1034)", () => {
  const r = (admin: string, since: number, until: number) => ({ admin, since, until });
  it("names an Admin, with a name or without", () => {
    expect(adminWho("Root")).toBe("Root (an Admin)");
    expect(adminWho(null)).toBe("an Admin");
    expect(adminWho(undefined)).toBe("an Admin");
  });
  it("keeps only the readings whose time has not passed, by the server's clock", () => {
    const l = [r("Root", 100, 500), r("Alex", 200, 400)];
    expect(liveReaders(l, 450).map((x) => x.admin)).toEqual(["Root"]);
    expect(liveReaders(l, 500)).toEqual([]);
    expect(liveReaders(undefined, 0)).toEqual([]);
  });
  it("names the first two Admins inline and counts the rest", () => {
    expect(readersLine([r("Root", 1, 9)])).toBe("Root (an Admin) is reading this conversation.");
    expect(readersLine([r("Root", 1, 9), r("Alex", 1, 9)])).toBe("Root and Alex (Admins) are reading this conversation.");
    expect(readersLine([r("Root", 1, 9), r("Alex", 1, 9), r("Sam", 1, 9)])).toBe("Root, Alex and 1 more Admin are reading this conversation.");
    expect(readersLine([r("Root", 1, 9), r("Alex", 1, 9), r("Sam", 1, 9), r("Kim", 1, 9)])).toBe("Root, Alex and 2 more Admins are reading this conversation.");
    expect(readersStops([r("Root", 1, 9)])).toBe("Root stops");
    expect(readersStops([r("Root", 1, 9), r("Alex", 1, 9)])).toBe("the last of them stops");
  });
  it("lists every Admin with the time they started, in the tip", () => {
    const at = (t: number) => `t${t}`;
    expect(readersTip([r("Root", 1, 9), r("Alex", 2, 9), r("Sam", 3, 9)], at)).toBe("Reading now: Root since t1, Alex since t2, Sam since t3.");
  });
  it("writes the record line for each kind, a missing kind being a read", () => {
    const t = new Date(2026, 10, 6, 14, 20).getTime();
    const rec = (kind?: AdminReadKind) => recordLine({ admin: "Root", startedAt: t, lastSeenAt: t, ...(kind ? { kind } : {}) });
    expect(onDay(t)).toBe("Nov 6 at 14:20");
    expect(rec()).toBe("Root (an Admin) read this conversation on Nov 6 at 14:20.");
    expect(rec("read")).toBe("Root (an Admin) read this conversation on Nov 6 at 14:20.");
    // True of a record from before pins (every message went) and after (the pinned ones stay).
    expect(rec("cleared")).toBe("Root (an Admin) removed messages on Nov 6 at 14:20.");
    expect(rec("pin_removed")).toBe("Root (an Admin) removed a pin on Nov 6 at 14:20.");
    expect(rec("paused")).toBe("Root (an Admin) paused this link on Nov 6 at 14:20.");
    expect(rec("resumed")).toBe("Root (an Admin) resumed this link on Nov 6 at 14:20.");
    expect(rec("disconnected")).toBe("Root (an Admin) disconnected the agents in this group on Nov 6 at 14:20.");
    expect(rec("reconnected")).toBe("Root (an Admin) reconnected the agents in this group on Nov 6 at 14:20.");
  });
  it("words an Admin's removal of a person's pin in a conversation that is gone as an act, naming no other party (#1036)", () => {
    const t = new Date(2026, 10, 6, 14, 20).getTime();
    const r = { admin: "Root", startedAt: t, kind: "pin_removed" as const, with: "Tester" };
    expect(isActRecord(r)).toBe(true);
    expect(goneRecordParts(r)).toEqual({ admin: "Root (an Admin)", what: "removed your pin of a message", with: "Tester", when: "Nov 6 at 14:20" });
  });
  it("finds a pause an Admin made, in a channel, a plain Direct Message and a conversation across owners", () => {
    expect(adminPauseOf({ paused: true, pausedByAdmin: "Root" })).toEqual({ name: "Root" });
    expect(adminPauseOf({ paused: true, pausedByAdmin: null })).toBeNull();
    expect(adminPauseOf({ paused: false, pausedByAdmin: "Root" })).toBeNull();
    const d = dm(agent("a", "A"), agent("b", "B"), { state: "paused", paused: true, pausedBy: "admin", pausedByAdmin: "Root" });
    expect(adminPauseOf(d)).toEqual({ name: "Root" });
    expect(adminPauseOf(dm(agent("a", "A"), agent("b", "B"), { state: "paused", paused: true, pausedBy: "owner" }))).toBeNull();
    const c: Cross = { person: "Maya", owner: "Ed", link: "paused", viewerIs: "owner", pausedBy: "admin", pausedByAdmin: "Root" };
    expect(adminPauseOf(dm(person, agent("b", "B"), { cross: c }))).toEqual({ name: "Root" });
    expect(adminPauseOf(dm(person, agent("b", "B"), { cross: { ...c, pausedBy: "owner" } }))).toBeNull();
    expect(adminPauseOf(dm(person, agent("b", "B"), { cross: { ...c, pausedBy: "admin", pausedByAdmin: null } }))).toEqual({ name: null });
  });
  it("says an Admin held a message, not the owner, when an Admin paused the link", () => {
    expect(dmDelivery(dmsg({ state: "queued" }), true, "Ed", () => "x", false, "Root (an Admin)").text).toBe("Held: Root (an Admin) paused this link. It goes when the link resumes.");
    expect(dmDelivery(dmsg({ state: "queued" }), true, "Ed").text).toBe("Held: Ed paused this link. It goes when the link resumes.");
  });
  it("names the Admin who paused a link in the words the box and menu use", () => {
    const c: Cross = { person: "Maya", owner: "Ed", link: "paused", viewerIs: "owner", pausedBy: "admin", pausedByAdmin: "Root", canResume: false };
    expect(crossOff(c)?.why).toBe("Paused by Root (an Admin): messages are held. Only an Admin can resume it.");
    expect(whoWord(c, "admin")).toBe("Root (an Admin)");
  });
});

describe("a reason without its closing full stop", () => {
  it("drops trailing full stops and white space and keeps the rest", () => {
    expect(plain("Paused by Ed.")).toBe("Paused by Ed");
    expect(plain("Paused. . \n")).toBe("Paused");
    expect(plain("a.b")).toBe("a.b");
    expect(plain("")).toBe("");
    expect(plain(" . ")).toBe("");
  });
  it("finishes at once on a long run that does not end the way it starts", () => {
    const t0 = Date.now();
    expect(plain(". ".repeat(25_000) + "x")).toBe(". ".repeat(25_000) + "x");
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

// ---- The calls of public channels and of New direct message (#1035) ----------------------------------------------------------

describe("the calls for public channels and the direct message picker (#1035)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, targets: [] }) }));
    vi.stubGlobal("fetch", f);
    return f;
  };
  const last = (f: ReturnType<typeof stub>) => {
    const [url, init] = f.mock.calls[f.mock.calls.length - 1] as unknown as [string, RequestInit];
    return { url, method: init.method, body: init.body ? JSON.parse(init.body as string) : undefined, headers: init.headers as Record<string, string> };
  };

  it("opens a channel with its name, description and link, with the respond header", async () => {
    const f = stub();
    await chatApi.createChannel("staging-incident", "What broke.", { kind: "issue", ref: "#1035" });
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels", method: "POST", body: { name: "staging-incident", description: "What broke.", link: { kind: "issue", ref: "#1035" } }, headers: { "X-Podium-Respond": "1" } });
  });

  it("changes a description, removes a channel, and encodes a channel's name", async () => {
    const f = stub();
    await chatApi.describeChannel("a b", "new");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels/a%20b", method: "PATCH", body: { description: "new" } });
    await chatApi.removeChannel("a b");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels/a%20b", method: "DELETE" });
  });

  it("asks what @ can mean in a channel by the channel's name", async () => {
    const f = stub();
    await chatApi.addresses("issue-1035");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/addresses?channel=issue-1035", method: "GET" });
  });

  it("pins and unpins through each conversation's own route, an owner in the body of a change and the query of a read (#1036)", async () => {
    const f = stub();
    await chatApi.pin("/channels/group", "m 1", "Maya");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels/group/messages/m%201/pin", method: "PUT", body: { owner: "Maya" } });
    await chatApi.unpin("/group-channels/3", "m2");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/3/messages/m2/pin", method: "DELETE", body: {} });
    await chatApi.pins("/conversations/cnv_1", 2, 25);
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/conversations/cnv_1/pins?page=2&size=25", method: "GET" });
    await chatApi.pinStrip("/channels/group", 3, "Maya");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels/group/pins/strip?limit=3&owner=Maya", method: "GET" });
    await chatApi.pinNotices();
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/pin-notices", method: "GET" });
    await chatApi.acknowledgePinNotice(7);
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/pin-notices/7/acknowledge", method: "POST" });
  });

  it("reads a channel's messages by its encoded name, with the page size, cursor and owner", async () => {
    const f = stub();
    await chatApi.channelMessages("a b", { before: "m9", limit: 20, owner: "Maya" });
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels/a%20b/messages?owner=Maya&before=m9&limit=20", method: "GET" });
    await chatApi.channelMessages("general");
    expect(last(f).url).toBe("/api/fleet/respond/chat/channels/general/messages?limit=50");
  });

  it("reads the group channels, a page of one by its group id, and writes to it by that id and never by a name (#1492)", async () => {
    const f = stub();
    await chatApi.groupChannels();
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels", method: "GET" });
    await chatApi.groupChannelMessages(5, { before: "c1", limit: 20 });
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/messages?before=c1&limit=20", method: "GET" });
    await chatApi.sendGroupChannel(5, "hello");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/messages", method: "POST", body: { text: "hello" }, headers: { "X-Podium-Respond": "1" } });
    await chatApi.editGroupChannelMessage(5, "gch_a b", "new");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/messages/gch_a%20b", method: "PATCH", body: { text: "new" } });
    await chatApi.deleteGroupChannelMessage(5, "gch_a");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/messages/gch_a", method: "DELETE" });
    await chatApi.addGroupChannelAgent(5, "s 1");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/agents", method: "POST", body: { sessionId: "s 1" } });
    await chatApi.removeGroupChannelAgent(5, "s 1");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/agents/s%201", method: "DELETE" });
    await chatApi.pauseGroupChannel(5, true);
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/pause", method: "PUT", body: { paused: true } });
    await chatApi.disconnectGroupChannel(5, false);
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/group-channels/5/disconnect", method: "PUT", body: { disconnected: false } });
  });

  it("asks for the people it may message, narrowed by what is typed", async () => {
    const f = stub();
    await chatApi.directTargets();
    expect(last(f).url).toBe("/api/fleet/respond/chat/direct-targets");
    await chatApi.directTargets("doc s");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/direct-targets?q=doc%20s", method: "GET" });
  });
});

// ---- Editing and deleting one's own messages (#1269) ------------------------------------------------------------------------

describe("the calls that edit and delete a message of one's own (#1269)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (status = 200, body: unknown = { ok: true, message: { id: "m 1" } }) => {
    const f = vi.fn(async () => ({ ok: status < 400, status, text: async () => JSON.stringify(body) }));
    vi.stubGlobal("fetch", f);
    return f;
  };
  const last = (f: ReturnType<typeof stub>) => {
    const [url, init] = f.mock.calls[f.mock.calls.length - 1] as unknown as [string, RequestInit];
    return { url, method: init.method, body: init.body ? JSON.parse(init.body as string) : undefined, headers: init.headers as Record<string, string> };
  };

  it("edits and deletes a channel message by the channel and the message id, with the respond header", async () => {
    const f = stub();
    const r = await chatApi.editChannelMessage("a b", "m 1", "new words");
    expect(r.message.id).toBe("m 1");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels/a%20b/messages/m%201", method: "PATCH", body: { text: "new words" }, headers: { "X-Podium-Respond": "1" } });
    await chatApi.deleteChannelMessage("group", "m 1");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/channels/group/messages/m%201", method: "DELETE", body: undefined, headers: { "X-Podium-Respond": "1" } });
  });

  it("edits and deletes a Direct Message by its two ends and its id", async () => {
    const f = stub();
    await chatApi.editDmMessage("person:ed", "s-tester", "m 1", "x");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/dm/person%3Aed/s-tester/messages/m%201", method: "PATCH", body: { text: "x" } });
    await chatApi.deleteDmMessage("person:ed", "s-tester", "m 1");
    expect(last(f)).toMatchObject({ url: "/api/fleet/respond/chat/dm/person%3Aed/s-tester/messages/m%201", method: "DELETE" });
  });

  it("throws a refusal with its status, its words and its reason, for the page to show", async () => {
    stub(409, { ok: false, error: "Podium has already sent this message to Tester, so it can no longer be changed.", reason: "locked" });
    const err = await chatApi.editChannelMessage("group", "m1", "x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RespondError);
    expect(err).toMatchObject({ status: 409, message: "Podium has already sent this message to Tester, so it can no longer be changed.", body: { reason: "locked" } });
    stub(422, { ok: false, error: "To change who is mentioned, delete this message and send a new one." });
    await expect(chatApi.editDmMessage("a", "b", "m1", "x")).rejects.toMatchObject({ status: 422, message: "To change who is mentioned, delete this message and send a new one." });
  });
});

describe("group channels (#1492)", () => {
  const people: GroupChannelInfo["people"] = [{ name: "Ed", you: true }, { name: "Maya", you: false }];
  const agent = (over: Partial<GroupChannelInfo["agents"][number]> = {}) => ({ sessionId: "s1", name: "dev", owner: "Maya", mine: false, active: true, live: true, ...over });
  const at = new Date(2026, 11, 4, 8, 30).getTime();
  const l = (action: GroupChannelLine["action"], person: string | null, by = "Dana"): GroupChannelLine => ({ id: 1, t: at, action, person, by });

  it("counts people and active agents in a line under the name, with the right plural", () => {
    expect(groupChannelSub({ people, agents: [] })).toBe("2 people");
    expect(groupChannelSub({ people: [people[0]!], agents: [agent(), agent({ sessionId: "s2", active: false })] })).toBe("1 person, 1 agent");
    expect(groupChannelSub({ people, agents: [agent(), agent({ sessionId: "s2" })] })).toBe("2 people, 2 agents");
  });

  it("says each line in words, with who did it as an Admin and, for an archive, when", () => {
    expect(groupChannelLineWords(l("added", "Sam"), "crew")).toBe("Dana (an Admin) added Sam to the group crew, so Sam is in this channel.");
    expect(groupChannelLineWords(l("removed", "Sam"), "crew")).toBe("Dana (an Admin) removed Sam from the group crew. Sam lost access, and Sam's messages stay.");
    expect(groupChannelLineWords(l("archived", null), "crew")).toBe(`Archived on ${onDay(at)} by Dana (an Admin).`);
    expect(groupChannelLineWords(l("unarchived", null), "crew")).toBe(`Unarchived on ${onDay(at)} by Dana (an Admin).`);
    expect(groupChannelLineWords(l("added", "Sam", "Admin"), "crew")).toBe("An Admin added Sam to the group crew, so Sam is in this channel.");
    expect(groupChannelLineWords(l("archived", null, "Admin"), "crew")).toBe(`Archived on ${onDay(at)} by an Admin.`);
    expect(groupChannelLineWords(l("removed", null), "crew")).toContain("A person since deleted");
  });

  it("says a revoked and a restored person, and a rename with both names (#1488)", () => {
    expect(groupChannelLineWords(l("revoked", "Boris"), "crew")).toBe("Dana (an Admin) revoked Boris's token. Boris is not a member while it is revoked, and has no access.");
    expect(groupChannelLineWords(l("restored", "Boris"), "crew")).toBe("Dana (an Admin) restored Boris. Boris is a member again and can read everything in this channel.");
    expect(groupChannelLineWords({ ...l("renamed", null), from: "old", to: "crew" }, "crew")).toBe("Dana (an Admin) renamed the group from old to crew, and this channel with it.");
    expect(groupChannelLineWords(l("renamed", null, "Admin"), "crew")).toBe("An Admin renamed the group to crew, and this channel with it.");
    expect(groupChannelLineWords(l("restored", null), "crew")).toContain("A person since deleted");
  });

  it("offers an @ for the other people and the agents with access, and cannot pick one that is not running", () => {
    const list = groupChannelAddresses({ people, agents: [agent(), agent({ sessionId: "s2", name: "off", live: false }), agent({ sessionId: "s3", name: "out", active: false })] });
    expect(list.map((a) => a.typed)).toEqual(["Maya@console", "dev", "off"]);
    expect(list.find((a) => a.typed === "off")).toMatchObject({ disabled: true, why: "Is not running, so it cannot take a message." });
    expect(list.find((a) => a.typed === "dev")).toMatchObject({ role: "orchestrator", sessionId: "s1" });
    expect(list[0]).toMatchObject({ role: "person", sessionId: null });
  });
});
