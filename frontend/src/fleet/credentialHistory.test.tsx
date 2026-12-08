// My reporters > Credential history (#1434, mockup/podium-memory-notices.html, view 5): the notices of a replaced credential, the first use marked, and the history table the person keeps.
// Nothing here removes a record: a line's X hides it in this browser only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { CredentialNotices, useCredentials, useCredentialsPage } from "./CredentialHistory";
import { NoticeCorner } from "./components/NoticeCorner";
import { setListOpen } from "./components/noticeStore";
import type { CredentialsApi, CredentialsRead } from "./respondApi";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const AT = new Date(2026, 10, 26, 14, 2).getTime();
const read = (over: Partial<CredentialsRead> = {}): CredentialsRead => ({
  serverTime: AT + 3_600_000,
  notices: [],
  history: { total: 0, page: 1, pageSize: 25, rows: [] },
  ...over,
});
const row = (id: string, kind: "token_rotated" | "token_issued" | "config_reissued", over: Record<string, unknown> = {}) => ({ id, kind, at: AT, byName: "Dana", firstUsedAt: null, firstUsedDetail: null, ...over });
const notice = (id: string, kind: "token_rotated" | "token_issued" | "config_reissued", over: Record<string, unknown> = {}) => ({ ...row(id, kind), personName: "Sam", mine: true, projects: [] as string[], ...over });

function api(data: CredentialsRead | ((page: number, size: number) => CredentialsRead)) {
  return { read: vi.fn(async (page: number, size: number) => (typeof data === "function" ? data(page, size) : data)) } satisfies CredentialsApi;
}
/** The history as My reporters places it, and the notices as the console raises them on every page. */
function Page({ a, rev = 0, on = true }: { a: CredentialsApi; rev?: number; on?: boolean }) {
  const { history } = useCredentialsPage(a, on, rev);
  return (
    <>
      {history}
      <CredentialNotices api={a} on={on} rev={rev} />
      <NoticeCorner />
    </>
  );
}
/** Every notice: the popup shows one, so the list is opened once the first has arrived. */
async function everyNotice() {
  await screen.findByTestId("credential-notice");
  act(() => setListOpen(true));
  return within(screen.getByRole("dialog", { name: "Notifications" })).getAllByTestId("credential-notice");
}

describe("the notices of a replaced credential", () => {
  it("are a warning for the replacement and an ordinary notice for the first use of the new credential", async () => {
    render(<Page a={api(read({ notices: [notice("a", "token_rotated", { firstUsedAt: AT + 60_000 })] }))} />);
    const lines = await everyNotice();
    expect(lines.map((l) => l.getAttribute("data-severity"))).toEqual(["warn", "info"]);
    // Each carries the server's own time.
    expect(lines.map((l) => l.querySelector("time")!.getAttribute("datetime"))).toEqual([new Date(AT).toISOString(), new Date(AT + 60_000).toISOString()]);
  });

  it("say who did it, what, when, and what to do, in the person's words, with a severity shape and an X", async () => {
    render(<Page a={api(read({ notices: [notice("a", "token_rotated")], history: { total: 1, page: 1, pageSize: 25, rows: [row("a", "token_rotated")] } }))} />);
    const line = (await screen.findAllByTestId("credential-notice"))[0]!;
    expect(line).toHaveTextContent("Dana (an Admin) rotated your console token and was shown it.");
    expect(line).toHaveTextContent("Nov 26 at 2:02 PM");
    expect(line).toHaveTextContent("Your reporter keeps working. If you did not expect this, ask Dana. This stays in your credential history.");
    expect(within(line).getByRole("button", { name: /^Close notice/ })).toBeInTheDocument();
  });

  it("word each of the three actions, and a maintainer's notice as one told as a maintainer", async () => {
    render(
      <Page
        a={api(
          read({
            notices: [notice("c", "config_reissued"), notice("b", "token_issued"), notice("m", "token_rotated", { mine: false, personName: "Priya", projects: ["garden", "shop"] })],
          }),
        )}
      />,
    );
    const lines = (await everyNotice()).map((l) => l.textContent);
    expect(lines[0]).toContain("Dana (an Admin) reissued your reporter config and was shown it.");
    expect(lines[0]).toContain("Your old certificate stopped working.");
    expect(lines[1]).toContain("Dana (an Admin) issued you a new console token and was shown it.");
    expect(lines[1]).toContain("It replaces the revoked one.");
    expect(lines[2]).toContain("Dana (an Admin) rotated Priya’s console token and was shown it.");
    expect(lines[2]).toContain("You are told as a maintainer of garden and shop.");
    expect(lines[2]).not.toContain("ask Dana");
  });

  it("mark the first sign-in and the first reporter connection with the new credential", async () => {
    const used = AT + 7 * 60_000;
    render(<Page a={api(read({ notices: [notice("a", "token_rotated", { firstUsedAt: used }), notice("b", "config_reissued", { firstUsedAt: used + 60_000, firstUsedDetail: "build-box" })] }))} />);
    const text = (await everyNotice()).map((l) => l.textContent).join("\n");
    expect(text).toContain("First sign-in with the new token.");
    expect(text).toContain("Nov 26 at 2:09 PM");
    expect(text).toContain("First connection with the new certificate.");
    expect(text).toContain("Nov 26 at 2:10 PM, from build-box");
  });

  it("hide a line in this browser only: the X keeps the record in the history, and it stays hidden after a reload", async () => {
    const data = read({ notices: [notice("a", "token_rotated")], history: { total: 1, page: 1, pageSize: 25, rows: [row("a", "token_rotated")] } });
    const first = render(<Page a={api(data)} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Close notice/ }));
    expect(screen.queryByTestId("credential-notice")).toBeNull();
    // The record is still on the page, in the history.
    expect(screen.getByRole("table", { name: "Credential history" })).toHaveTextContent("Console token rotated");
    first.unmount();
    render(<Page a={api(data)} />);
    await screen.findByRole("table", { name: "Credential history" });
    expect(screen.queryByTestId("credential-notice")).toBeNull();
  });

  it("name up to three projects and count the rest, and say a project Priya is in when none is known", async () => {
    const mk = (projects: string[]) => notice("m" + projects.length, "token_rotated", { mine: false, personName: "Priya", projects });
    render(<Page a={api(read({ notices: [mk(["a", "b", "c", "d", "e"]), mk(["solo"]), mk([])] }))} />);
    const text = (await everyNotice()).map((l) => l.textContent).join("\n");
    expect(text).toContain("You are told as a maintainer of a, b, c and 2 more.");
    expect(text).toContain("You are told as a maintainer of solo.");
    expect(text).toContain("You are told as a maintainer of a project Priya is in.");
  });

  it("tell the hour in 12 hours: midnight is 12:05 AM and noon 12:30 PM", async () => {
    const midnight = new Date(2026, 10, 26, 0, 5).getTime();
    const noon = new Date(2026, 10, 26, 12, 30).getTime();
    render(<Page a={api(read({ notices: [notice("a", "token_rotated", { at: midnight }), notice("b", "token_issued", { at: noon })] }))} />);
    const text = (await everyNotice()).map((l) => l.textContent).join("\n");
    expect(text).toContain("Nov 26 at 12:05 AM");
    expect(text).toContain("Nov 26 at 12:30 PM");
  });

  it("show one in the popup with its place among them, and all of them in the list", async () => {
    const notices = [1, 2, 3, 4, 5].map((n) => notice(`n${n}`, "token_rotated"));
    render(<Page a={api(read({ notices }))} />);
    expect(await screen.findAllByTestId("credential-notice")).toHaveLength(1);
    expect(screen.getByTestId("notice-pager")).toHaveTextContent("1 of 5");
    expect(await everyNotice()).toHaveLength(5);
  });

  it("are not drawn for an Admin's own change to their own token, which the server leaves out, and are none when there is nothing", async () => {
    render(<Page a={api(read())} />);
    await screen.findByRole("heading", { name: "Credential history" });
    expect(screen.queryByTestId("credential-notice")).toBeNull();
  });
});

describe("the credential history table", () => {
  const rows = [row("c", "config_reissued", { firstUsedAt: AT + 18 * 60_000, firstUsedDetail: "build-box" }), row("b", "token_rotated", { firstUsedAt: AT + 7 * 60_000 }), row("a", "token_issued", { at: AT - 60 * 86_400_000 })];

  it("lists when, what changed, by whom and the first use of the new one, newest first", async () => {
    render(<Page a={api(read({ history: { total: 3, page: 1, pageSize: 25, rows } }))} />);
    const table = await screen.findByRole("table", { name: "Credential history" });
    const body = within(table).getAllByRole("row").slice(1);
    expect(body).toHaveLength(3);
    expect(body[0]).toHaveTextContent("Nov 26, 2:02 PM");
    expect(body[0]).toHaveTextContent("Reporter config reissued");
    expect(body[0]).toHaveTextContent("Dana, an Admin");
    expect(body[0]).toHaveTextContent("First connection Nov 26, 2:20 PM, build-box");
    expect(body[1]).toHaveTextContent("Console token rotated");
    expect(body[1]).toHaveTextContent("First sign-in Nov 26, 2:09 PM");
    expect(body[2]).toHaveTextContent("New console token issued");
    expect(body[2]).toHaveTextContent("Not used yet");
    expect(screen.getByText("Nothing can remove these lines.")).toBeInTheDocument();
  });

  it("says so when no credential has been replaced", async () => {
    render(<Page a={api(read())} />);
    expect(await screen.findByText("No credential of yours has been replaced.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("has nothing that changes or removes a record: no button but the pager's", async () => {
    render(<Page a={api(read({ history: { total: 3, page: 1, pageSize: 25, rows } }))} />);
    const table = await screen.findByRole("table", { name: "Credential history" });
    expect(within(table).queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("button", { name: /delete|remove|clear/i })).toBeNull();
  });

  it("pages at the server: Next asks for page 2, and a different size asks for the first page again", async () => {
    const a = api((page, size) => read({ history: { total: 60, page, pageSize: size, rows: [row(`p${page}`, "token_rotated")] } }));
    render(<Page a={a} />);
    await screen.findByText("Showing 1 to 25 of 60");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Showing 26 to 50 of 60");
    expect(a.read).toHaveBeenLastCalledWith(2, 25);
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await waitFor(() => expect(a.read).toHaveBeenLastCalledWith(1, 50));
  });
});

describe("the page reads again when the stream says a credential changed, and not on a timer", () => {
  it("reads once, again when the counter moves, and not otherwise", async () => {
    vi.useFakeTimers();
    const a = api(read());
    const { rerender } = renderHook(({ rev }) => useCredentials(a, true, rev, 1, 25), { initialProps: { rev: 0 } });
    await act(async () => {});
    expect(a.read).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(a.read).toHaveBeenCalledTimes(1);
    rerender({ rev: 1 });
    await act(async () => {});
    expect(a.read).toHaveBeenCalledTimes(2);
  });

  it("reads nothing for a person who is not signed in", async () => {
    const a = api(read());
    render(<Page a={a} on={false} />);
    await act(async () => {});
    expect(a.read).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Credential history" })).toBeNull();
  });

  it("says it could not read, and tries again with the next change", async () => {
    // The page and the console's notices each read, so the server is down for both until it is not.
    const a = { read: vi.fn().mockRejectedValue(new Error("down")) } satisfies CredentialsApi;
    const { rerender } = render(<Page a={a} rev={0} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your credential history");
    // A read that fails draws no notice: an error is never one.
    expect(screen.queryByTestId("credential-notice")).toBeNull();
    a.read.mockResolvedValue(read());
    rerender(<Page a={a} rev={1} />);
    expect(await screen.findByText("No credential of yours has been replaced.")).toBeInTheDocument();
  });
});
