// Admin > People with certificates (#587, T9): the two credential cells, the Actions menu, the confirmation rows and the show-once box.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AdminView } from "./AdminView";
import { fakeServer } from "./fakeAdmin";
import { certCell } from "./peopleCert";
import type { PersonRow } from "./adminApi";

const NOW = Date.parse("2026-10-21T12:00:00Z");

class QuietSource {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", QuietSource);
  // Days left are counted from now, so the clock is fixed; timers stay real because the page waits on fetches.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
const person = (certificate: PersonRow["certificate"]) => ({ certificate }) as PersonRow;

async function unlock() {
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Priya" } });
  fireEvent.change(screen.getByLabelText("Token"), { target: { value: "right" } });
  fireEvent.click(screen.getByRole("button", { name: "Unlock Admin" }));
  await screen.findByRole("navigation", { name: "Admin sections" });
}
const rowOf = (name: string) => screen.getByText(name).closest("tr")!;
const confirmRow = () => document.querySelector<HTMLElement>("tr.confirmrow")!;
const choose = (name: string, item: string) => fireEvent.click(within(rowOf(name)).getByRole("menuitem", { name: item }));

describe("the Reporter certificate cell", () => {
  it("reads none, revoked, valid, renewal due, lapses soon and expired", () => {
    expect(certCell(person(null), NOW)).toMatchObject({ stage: "off", text: "none", live: false, downloadable: false });
    expect(certCell(person({ notAfter: day(40), revoked: true }), NOW)).toMatchObject({ stage: "off", text: "revoked", live: false, downloadable: false });
    expect(certCell(person({ notAfter: day(71), revoked: false }), NOW)).toMatchObject({ stage: "ok", text: "valid", live: true, downloadable: true });
    const due = certCell(person({ notAfter: day(23), revoked: false }), NOW);
    expect(due).toMatchObject({ stage: "soon", text: "renewal due", live: true });
    expect(due.note).toContain("renews it itself");
    // Ten days or fewer with no renewal: the reporter has not connected in weeks, so an Admin should reissue in time (#665).
    const soon = certCell(person({ notAfter: day(6), revoked: false }), NOW);
    expect(soon).toMatchObject({ stage: "serious", text: "lapses soon", live: true, downloadable: true });
    expect(soon.note).toBe(`Expires ${day(6).slice(0, 10)}, 6 days left, and the reporter has not renewed it. Reissue the config before then.`);
    expect(certCell(person({ notAfter: day(3), revoked: false }), NOW)).toMatchObject({ stage: "critical", text: "lapses soon", live: true });
    // No grace: a certificate past its end is refused and cannot renew, so there is no in-grace state.
    const dead = certCell(person({ notAfter: day(-8), revoked: false }), NOW);
    expect(dead).toMatchObject({ stage: "expired", text: "expired", live: false, downloadable: true });
    expect(dead.note).toBe(`Expired ${day(-8).slice(0, 10)}. The reporter is refused and cannot renew. Reissue the config.`);
    expect(certCell(person({ notAfter: day(-51), revoked: false }), NOW)).toMatchObject({ stage: "expired", text: "expired" });
  });
  it("is due when the reporter would renew: 30 days left, or half the lifetime when that is shorter (#672)", () => {
    // A 30-day certificate, 29 days left: the reporter waits until day 15, so it is not due yet.
    expect(certCell(person({ notBefore: day(-1), notAfter: day(29), revoked: false }), NOW)).toMatchObject({ stage: "ok", text: "valid" });
    expect(certCell(person({ notBefore: day(-16), notAfter: day(14), revoked: false }), NOW)).toMatchObject({ stage: "soon", text: "renewal due" });
    // A 90-day certificate keeps the 30-day line, and a row with no start date does too.
    expect(certCell(person({ notBefore: day(-40), notAfter: day(50), revoked: false }), NOW)).toMatchObject({ stage: "ok" });
    expect(certCell(person({ notBefore: day(-70), notAfter: day(20), revoked: false }), NOW)).toMatchObject({ stage: "soon" });
    expect(certCell(person({ notAfter: day(29), revoked: false }), NOW)).toMatchObject({ stage: "soon" });
    expect(certCell(person({ notBefore: day(40), notAfter: day(29), revoked: false }), NOW)).toMatchObject({ stage: "soon" });
  });
});

describe("the People table", () => {
  it("has a cell for each credential, no Status column, and the token id in the token's note", async () => {
    const s = fakeServer({ people: 3 });
    s.people[0]!.certificate = { notAfter: day(71), revoked: false };
    s.people[1]!.certificate = { notAfter: day(-51), revoked: false };
    s.people[2]!.revokedAt = 5;
    s.people[2]!.certificate = { notAfter: day(40), revoked: true };
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    const heads = within(screen.getByRole("table")).getAllByRole("columnheader").map((h) => h.textContent);
    expect(heads).toEqual(["", "Person↑", "Groups", "Machines seen", "Reporter certificate", "Console token", "Last report", "Actions"]);
    expect(within(rowOf("person-000")).getByText("valid")).toBeInTheDocument();
    expect(within(rowOf("person-001")).getByText("expired")).toBeInTheDocument();
    expect(within(rowOf("person-002")).getAllByText("revoked")).toHaveLength(2);
    expect(within(rowOf("person-000")).getByText("active").closest(".tip")).toHaveAccessibleDescription("Token pdm_0123456789ab.");
    expect(within(rowOf("person-000")).getByText("valid").closest(".tip")).toHaveAccessibleDescription("Expires 2026-12-31, 71 days left.");
  });

  it("has no TLS-off state: a person with no certificate reads none, and Reissue config and Revoke all are open", async () => {
    fakeServer({ people: 1 });
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    expect(within(rowOf("person-000")).queryByText("TLS is off")).toBeNull();
    expect(within(rowOf("person-000")).getByText("none")).toBeInTheDocument();
    for (const name of ["Download certificate", "Revoke certificate"]) expect(within(rowOf("person-000")).getByRole("menuitem", { name })).toBeDisabled();
    for (const name of ["Reissue config…", "Revoke all…", "Rotate token"]) expect(within(rowOf("person-000")).getByRole("menuitem", { name })).toBeEnabled();
  });
});

describe("the Actions menu", () => {
  it("groups the actions, disables what does not apply, and moves with the arrow keys, Home, End and Escape", async () => {
    const s = fakeServer({ people: 1 });
    s.people[0]!.certificate = { notAfter: day(71), revoked: false };
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    const row = rowOf("person-000");
    const menu = within(row).getByRole("menu");
    // A menu role must be focusable (S6852); -1 keeps it out of the Tab order, and the items take focus when it opens.
    expect(menu).toHaveAttribute("tabindex", "-1");
    expect(within(menu).getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Console token", "Reporter certificate", "Person"]);
    const summary = within(row).getByText("Actions", { selector: "summary" });
    const details = summary.closest("details")!;
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    const items = within(menu).getAllByRole("menuitem");
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(items[items.length - 1]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Home" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "End" });
    expect(items[items.length - 1]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "x" });
    expect(items[items.length - 1]).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(details.open).toBe(false);
    expect(summary).toHaveFocus();
    // Clicking outside, focus leaving, scrolling and resizing each close it.
    for (const close of [() => fireEvent.click(document.body), () => fireEvent.blur(items[0]!, { relatedTarget: document.body }), () => fireEvent.scroll(document.body), () => fireEvent(window, new Event("resize"))]) {
      act(() => {
        details.open = true;
        details.dispatchEvent(new Event("toggle"));
      });
      close();
      expect(details.open).toBe(false);
    }
  });

  it("focuses its items without scrolling, so opening it cannot scroll the page and close it (#629)", async () => {
    const s = fakeServer({ people: 1 });
    s.people[0]!.certificate = { notAfter: day(71), revoked: false };
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const details = within(rowOf("person-000")).getByText("Actions", { selector: "summary" }).closest("details")!;
    act(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    const menu = within(rowOf("person-000")).getByRole("menu");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "End" });
    fireEvent.keyDown(menu, { key: "Home" });
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(focus.mock.calls.every((c) => (c[0] as FocusOptions | undefined)?.preventScroll === true)).toBe(true);
    focus.mockRestore();
  });

  it("offers Issue new token to a person whose token is revoked, and Reissue config to one whose certificate is gone", async () => {
    const s = fakeServer({ people: 1 });
    s.people[0]!.revokedAt = 5;
    s.people[0]!.certificate = { notAfter: day(40), revoked: true };
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    const row = rowOf("person-000");
    expect(within(row).queryByRole("menuitem", { name: "Rotate token" })).toBeNull();
    expect(within(row).getByRole("menuitem", { name: "Issue new token" })).toBeEnabled();
    expect(within(row).getByRole("menuitem", { name: "Reissue config…" })).toBeEnabled();
    expect(within(row).getByRole("menuitem", { name: "Revoke all…" })).toBeDisabled();
    expect(within(row).getByRole("menuitem", { name: "Download certificate" })).toBeDisabled();
  });
});

describe("the confirmation row", () => {
  async function open(over: (s: ReturnType<typeof fakeServer>) => void = () => {}) {
    const s = fakeServer({ people: 2 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    s.people[0]!.certificate = { notAfter: day(71), revoked: false };
    s.people[1]!.groupIds = [1];
    s.people[1]!.certificate = { notAfter: day(71), revoked: false };
    over(s);
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    return s;
  }
  it.each([
    ["Revoke certificate", "Revoke person-000’s certificate?", "This stops the reporter that uses the certificate. Their token still works until you revoke it, and they can still sign in to the console. Revoke token or Revoke all cuts them off.", "POST /people/1/certificate/revoke"],
    ["Revoke token", "Revoke person-000’s token?", "They can no longer sign in to the console. Their reporter is refused too, because revoking the token revokes the certificate.", "POST /people/1/revoke"],
    ["Revoke all…", "Revoke all for person-000?", "Their reporter and their console sign-in stop at once. Their open sessions stay on the wall until they end.", "POST /people/1/revoke-all"],
  ])("%s names what will happen in a full-width row, and does it only on the button", async (item, title, body, call) => {
    const s = await open();
    choose("person-000", item);
    const row = confirmRow();
    expect(row).toBeInTheDocument();
    expect(row.querySelector("td")).toHaveAttribute("colspan", "8");
    expect(within(row as HTMLElement).getByRole("alert")).toHaveTextContent(title);
    expect(row).toHaveTextContent(body);
    expect(row.previousElementSibling).toBe(rowOf("person-000"));
    // Focus moves to the confirming button in code, not with autoFocus (#668).
    expect(within(row as HTMLElement).getByRole("button", { name: item.replace("…", "") })).toHaveFocus();
    expect(s.calls).not.toContain(call);
    fireEvent.click(within(row as HTMLElement).getByRole("button", { name: item.replace("…", "") }));
    await waitFor(() => expect(s.calls).toContain(call));
    await waitFor(() => expect(confirmRow()).toBeNull());
  });

  it("says in the Reporting people help that a revoked certificate leaves the token working", async () => {
    await open();
    expect(document.body).toHaveTextContent("Revoking a certificate stops the reporter that uses it and leaves the console; the token still works until it is revoked. Revoke token or Revoke all cuts the person off.");
  });

  it("Cancel closes it and does nothing", async () => {
    const s = await open();
    choose("person-000", "Revoke certificate");
    fireEvent.click(within(confirmRow() as HTMLElement).getByRole("button", { name: "Cancel" }));
    expect(confirmRow()).toBeNull();
    expect(s.calls.filter((c) => c.startsWith("POST /people/"))).toEqual([]);
  });

  it("Escape and Cancel close the confirmation and return focus to that row's Actions button (#672)", async () => {
    await open();
    for (const close of ["Escape", "Cancel"]) {
      choose("person-000", "Revoke certificate");
      const ask = confirmRow() as HTMLElement;
      if (close === "Escape") fireEvent.keyDown(within(ask).getByRole("button", { name: "Revoke certificate" }), { key: "Escape" });
      else fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
      expect(confirmRow()).toBeNull();
      expect(within(rowOf("person-000")).getByLabelText("Actions for person-000"), close).toHaveFocus();
    }
  });

  it("tells an Administrator's revoke that their open Admin session locks, and shows a refusal in place", async () => {
    const s = await open((x) => (x.personError = "Add or move another Administrator first."));
    choose("person-001", "Revoke token");
    expect(confirmRow()).toHaveTextContent("Their open Admin session locks.");
    fireEvent.click(within(confirmRow() as HTMLElement).getByRole("button", { name: "Revoke token" }));
    expect(await screen.findByText("Add or move another Administrator first.")).toBeInTheDocument();
    expect(s.people[1]!.revokedAt).toBeNull();
  });

  it("words a rotation, and says revoking the token revokes the certificate", async () => {
    fakeServer({ people: 1 });
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    choose("person-000", "Revoke token");
    expect(confirmRow()).toHaveTextContent("Their reporter is refused too, because revoking the token revokes the certificate.");
    expect(confirmRow()).not.toHaveTextContent("refused at once");
    choose("person-000", "Rotate token");
    expect(confirmRow()).toHaveTextContent("Their reporter keeps working.");
    expect(document.querySelectorAll("tr.confirmrow")).toHaveLength(1);
  });
});

describe("a replaced credential says who is told (#1434)", () => {
  const told = (name: string) => `${name} and the maintainers of their projects are told that you replaced it and were shown it.`;
  const ask = async (action: string, setup: (s: ReturnType<typeof fakeServer>) => void = () => {}) => {
    const s = fakeServer({ people: 1 });
    setup(s);
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    choose("person-000", action);
    return confirmRow();
  };

  it("tells the Admin, in a paragraph of its own, that the person and the maintainers are told, for Rotate token, Issue new token and Reissue config", async () => {
    for (const [action, setup] of [["Rotate token", () => {}], ["Issue new token", (s: ReturnType<typeof fakeServer>) => void (s.people[0]!.revokedAt = 5)], ["Reissue config…", () => {}]] as const) {
      const row = await ask(action, setup);
      const paragraphs = [...row.querySelectorAll("p")].map((p) => p.textContent);
      expect(paragraphs).toContain(told("person-000"));
      document.body.innerHTML = "";
    }
  });

  it("says nothing of it for a revoke, which shows no credential", async () => {
    const row = await ask("Revoke token");
    expect(row).not.toHaveTextContent("maintainers of their projects");
  });
});

describe("Issue new token (#629)", () => {
  const body = "A new token replaces the revoked one and is shown once. They can sign in to the console with it.";
  const ask = async (setup: (s: ReturnType<typeof fakeServer>) => void) => {
    const s = fakeServer({ people: 1 });
    s.people[0]!.revokedAt = 5;
    setup(s);
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    choose("person-000", "Issue new token");
    return confirmRow();
  };

  it("says the reporter stays refused until Reissue config, when the certificate is revoked", async () => {
    const row = await ask((s) => {
      s.people[0]!.certificate = { notAfter: day(40), revoked: true };
    });
    expect(row).toHaveTextContent(`${body} Their reporter stays refused until you choose Reissue config.`);
  });

  it("leaves the wording as it was when the person has no certificate, or when the certificate is live", async () => {
    const off = await ask(() => {});
    expect(off.textContent).toContain(body);
    expect(off.textContent).not.toContain("Reissue config");
    cleanup();
    const live = await ask((s) => {
      s.people[0]!.certificate = { notAfter: day(40), revoked: false };
    });
    expect(live.textContent).toContain(body);
    expect(live.textContent).not.toContain("Reissue config");
  });
});

describe("the show-once box", () => {
  const saved: { href: string; download: string }[] = [];
  beforeEach(() => {
    saved.length = 0;
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ href: this.href, download: this.download });
    });
  });

  it("gives the token and the reporter config after Create user, with no primary button in the box", async () => {
    fakeServer();
    render(<AdminView />);
    await unlock();
    // The help line promises the config without a TLS condition: TLS is always on (#683).
    expect(await screen.findByText("Adds the person and makes their token and their reporter config. Both are shown once, right after you create them.")).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Dana" } });
    fireEvent.click(screen.getByRole("button", { name: "Create user" }));
    const box = (await screen.findByRole("heading", { name: "Token and reporter config for Dana" })).closest("section")!;
    expect(box).toHaveTextContent("pdm_aaaaaaaaaaaa_");
    expect(box).not.toHaveTextContent("serverUrl");
    expect(box).toHaveTextContent("reporter-config-dana-1760000000.pem");
    expect(box).toHaveTextContent("~/.podium/");
    expect(box).toHaveTextContent("PODIUM_REPORTER_CONFIG");
    // No session or machine is in view, so the step names the generic harness and gives OpenCode's side (#1359).
    expect(box).toHaveTextContent("on the machine where your agentic harness runs. Every new session on that machine uses it");
    expect(box).toHaveTextContent("or, for OpenCode, in ~/.podium/config.env");
    expect(box).toHaveTextContent("Start a new session after you save it (in OpenCode, restart its service)");
    expect(box).not.toHaveTextContent("Claude Code session");
    expect(box).toHaveTextContent("needs Node.js on the machine’s PATH");
    expect(box.querySelector(".btn.pri")).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "Download reporter config" }));
    expect(saved).toEqual([{ href: "blob:x", download: "reporter-config-dana-1760000000.pem" }]);
    expect(within(box).getByRole("status")).toHaveTextContent("Saved reporter-config-dana-1760000000.pem.");
    fireEvent.click(within(box).getByRole("button", { name: "I have saved it" }));
    expect(screen.queryByRole("heading", { name: /Dana/ })).toBeNull();
  });

  it("copies the token alone, which is for the console and not for a reporter, and says when it cannot", async () => {
    fakeServer({ people: 1 });
    const write = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("no"));
    vi.stubGlobal("navigator", { clipboard: { writeText: write } });
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    choose("person-000", "Rotate token");
    fireEvent.click(within(confirmRow()).getByRole("button", { name: "Rotate token" }));
    const box = (await screen.findByRole("heading", { name: "Token for person-000" })).closest("section")!;
    expect(within(box).queryByRole("button", { name: "Download reporter config" })).toBeNull();
    // A token is only for the console (#683): the box holds the token alone, with no reporter settings to paste.
    expect(box).not.toHaveTextContent("userName");
    expect(box).not.toHaveTextContent("serverUrl");
    expect(within(box).queryByRole("button", { name: "Copy token settings" })).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "Copy token" }));
    expect(await within(box).findByText("Copied.")).toBeInTheDocument();
    expect(write.mock.calls[0]![0]).toMatch(/^pdm_cccccccccccc_\w+$/);
    fireEvent.click(within(box).getByRole("button", { name: "Copy token" }));
    expect(await within(box).findByText(/Could not copy/)).toBeInTheDocument();
  });

  it("shows only the file after Reissue config, and only the token after a rotation", async () => {
    const s = fakeServer({ people: 1 });
    s.people[0]!.certificate = { notAfter: day(71), revoked: false };
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    choose("person-000", "Reissue config…");
    fireEvent.click(within(confirmRow()).getByRole("button", { name: "Reissue config" }));
    const box = (await screen.findByRole("heading", { name: "Token and reporter config for person-000" })).closest("section")!;
    expect(box).toHaveTextContent("It replaces person-000’s old certificate, which stops working now.");
    expect(box.querySelector("#admin-once-code")).toBeNull();
    expect(within(box).queryByRole("button", { name: "Copy token" })).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "I have saved it" }));
    choose("person-000", "Rotate token");
    fireEvent.click(within(confirmRow()).getByRole("button", { name: "Rotate token" }));
    const tok = (await screen.findByRole("heading", { name: "Token for person-000" })).closest("section")!;
    expect(tok).toHaveTextContent("This is the only time the new token is shown.");
    expect(tok.querySelector("#admin-once-file")).toBeNull();
  });

  it("says when the certificate could not be made, and still shows the token, for the console, with where the reporter config comes from", async () => {
    fakeServer();
    const orig = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await orig(input, init);
        if (init?.method === "POST" && String(input).endsWith("/people")) {
          const body = (await res.json()) as Record<string, unknown>;
          delete body.config;
          body.configError = "Podium could not make the certificate. Reissue the config from the person once the server log shows why.";
          return new Response(JSON.stringify(body), { status: 201 });
        }
        return res;
      }),
    );
    render(<AdminView />);
    await unlock();
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Dana" } });
    fireEvent.click(screen.getByRole("button", { name: "Create user" }));
    expect(await screen.findByText(/Podium could not make the certificate/)).toBeInTheDocument();
    const box = screen.getByRole("heading", { name: "Token for Dana" }).closest("section")!;
    expect(box).toHaveTextContent("pdm_aaaaaaaaaaaa_");
    expect(box).toHaveTextContent("It is for Dana’s console sign-in, and a reporter does not use it.");
    expect(box).toHaveTextContent("choose Reissue config for Dana on Admin > People.");
    expect(box).not.toHaveTextContent("serverUrl");
  });

  it("downloads from under the base Admin was given (#629)", async () => {
    const s = fakeServer({ people: 1 });
    s.people[0]!.certificate = { notAfter: day(71), revoked: false };
    render(<AdminView base="/proxy/api/admin" />);
    await unlock();
    await screen.findByText("person-000");
    choose("person-000", "Download certificate");
    expect(saved).toEqual([{ href: expect.stringMatching(/\/proxy\/api\/admin\/people\/1\/certificate\.pem$/), download: "" }]);
  });

  it("downloads a person's public certificate from the row, and keeps the key out of it", async () => {
    const s = fakeServer({ people: 1 });
    s.people[0]!.certificate = { notAfter: day(71), revoked: false };
    render(<AdminView />);
    await unlock();
    await screen.findByText("person-000");
    choose("person-000", "Download certificate");
    expect(saved).toEqual([{ href: expect.stringMatching(/\/api\/admin\/people\/1\/certificate\.pem$/), download: "" }]);
    expect(await screen.findByText(/It has no private key\./)).toBeInTheDocument();
  });
});
