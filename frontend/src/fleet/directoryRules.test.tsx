// My reporters > Directories with no git remote (#1396): the rules of one reporter, the folders offered for a new one, and what a refusal says.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DirectoryRules } from "./DirectoryRules";
import type { BrainApi, DirectoryRules as Read } from "./respondApi";

afterEach(() => cleanup());

function brain(initial: Read) {
  let data = initial;
  const calls: string[] = [];
  const api: BrainApi = {
    projects: vi.fn(async () => ({ projects: [{ id: 1, name: "shop-web" }, { id: 2, name: "docs" }] })),
    rules: vi.fn(async (key: string, opts = {}) => {
      calls.push(`rules ${key} ${JSON.stringify(opts)}`);
      return data;
    }),
    setRule: vi.fn(async (key: string, directory: string, name: string) => {
      calls.push(`set ${key} ${directory} ${name}`);
      if (name === "taken-by-bad-luck") throw new Error("The server said no");
      data = { rules: { ...data.rules, total: 1, rows: [{ directory, project: name, createdAt: 1 }] }, unruled: { total: 0, rows: [] } };
      return { ok: true as const, directory, project: name, createdAt: 1 };
    }),
    removeRule: vi.fn(async (key: string, directory: string) => {
      calls.push(`remove ${key} ${directory}`);
      data = { rules: { ...data.rules, total: 0, rows: [] }, unruled: { total: 1, rows: [directory] } };
      return { ok: true as const, removed: true };
    }),
  };
  return { api, calls };
}
const none: Read = { rules: { total: 0, page: 1, pageSize: 25, rows: [] }, unruled: { total: 2, rows: ["/notes/a", "/notes/b"] } };
const REPORTERS = [{ key: "m1", machine: "laptop" }];

describe("directory rules", () => {
  it("shows nothing for a person with no reporter", () => {
    const { container } = render(<DirectoryRules api={brain(none).api} reporters={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("offers the folders the reporter saw, names one, and shows the rule", async () => {
    const b = brain(none);
    render(<DirectoryRules api={b.api} reporters={REPORTERS} />);
    expect(await screen.findByTestId("dirs-empty")).toHaveTextContent("No directory has been given a project");
    // The names of the person's projects are offered as they type.
    await waitFor(() => expect([...document.querySelectorAll("#pm-dir-projects option")].map((o) => (o as HTMLOptionElement).value)).toEqual(["shop-web", "docs"]));
    const select = screen.getByLabelText("Directory") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["/notes/a", "/notes/b"]);
    fireEvent.change(select, { target: { value: "/notes/b" } });
    fireEvent.change(screen.getByLabelText("Its project"), { target: { value: "notes" } });
    fireEvent.click(screen.getByTestId("dirs-add"));
    await waitFor(() => expect(b.calls).toContain("set m1 /notes/b notes"));
    expect(await screen.findByTestId("dirs-table")).toHaveTextContent("/notes/bnotes");
    expect(screen.getByText(/\/notes\/b is in the project notes\./)).toBeInTheDocument();
  });

  it("refuses an empty, long or odd name before asking, and shows the server's refusal", async () => {
    const b = brain(none);
    render(<DirectoryRules api={b.api} reporters={REPORTERS} />);
    const field = await screen.findByLabelText("Its project");
    const add = screen.getByTestId("dirs-add");
    fireEvent.click(add);
    // One sentence for all three, the one every other place that checks a project name says.
    const words = "Use letters, digits and hyphens only, 1 to 60 of them.";
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(words);
    // The error is the standard one, and it is what the field is described by while it shows.
    expect(alert).toHaveClass("err");
    expect(alert.id).toBe("pm-dir-e");
    expect(field).toHaveAttribute("aria-describedby", "pm-dir-e");
    fireEvent.change(field, { target: { value: "x".repeat(61) } });
    fireEvent.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    fireEvent.change(field, { target: { value: "two words" } });
    fireEvent.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(b.calls.some((c) => c.startsWith("set"))).toBe(false);
    fireEvent.change(field, { target: { value: "taken-by-bad-luck" } });
    fireEvent.click(add);
    expect(await screen.findByText("The server said no")).toBeInTheDocument();
  });

  it("describes the field by the hint while there is no error", async () => {
    render(<DirectoryRules api={brain(none).api} reporters={REPORTERS} />);
    const field = await screen.findByLabelText("Its project");
    expect(field).toHaveAttribute("aria-describedby", "pm-dir-h");
    expect(document.getElementById("pm-dir-h")).toHaveTextContent("Letters, digits and hyphens, at most 60.");
  });

  it("keeps the question open and says why when a removal fails", async () => {
    const b = brain({ rules: { total: 1, page: 1, pageSize: 25, rows: [{ directory: "/notes/a", project: "notes", createdAt: 1 }] }, unruled: { total: 0, rows: [] } });
    (b.api.removeRule as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("HTTP 500"));
    render(<DirectoryRules api={b.api} reporters={REPORTERS} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove the project of /notes/a" }));
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    // The reason is inside the dialog the person is looking at, which stays open.
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(dialog).toHaveTextContent("HTTP 500"));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // Asking again after it clears works, and a failure with no sentence says what to try.
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("says what to try when a failure has no sentence", async () => {
    const b = brain(none);
    (b.api.setRule as ReturnType<typeof vi.fn>).mockRejectedValueOnce("boom");
    render(<DirectoryRules api={b.api} reporters={REPORTERS} />);
    fireEvent.change(await screen.findByLabelText("Its project"), { target: { value: "notes" } });
    fireEvent.click(screen.getByTestId("dirs-add"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save that project. Check the connection and try again.");
  });

  it("removes a rule after asking and offers its folder again", async () => {
    const b = brain({ rules: { total: 1, page: 1, pageSize: 25, rows: [{ directory: "/notes/a", project: "notes", createdAt: 1 }] }, unruled: { total: 0, rows: [] } });
    render(<DirectoryRules api={b.api} reporters={REPORTERS} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove the project of /notes/a" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Memories are not deleted.");
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    await waitFor(() => expect(b.calls).toContain("remove m1 /notes/a"));
    expect(await screen.findByLabelText("Directory")).toBeInTheDocument();
  });

  it("asks for the reporter that is picked, sorted and paged by the server", async () => {
    const b = brain(none);
    render(<DirectoryRules api={b.api} reporters={[...REPORTERS, { key: "m2", machine: "studio" }]} />);
    await screen.findByTestId("dirs-empty");
    fireEvent.change(screen.getByLabelText("Reporter"), { target: { value: "m2" } });
    await waitFor(() => expect(b.calls.some((c) => c.startsWith("rules m2"))).toBe(true));
    expect(b.calls[0]).toBe('rules m1 {"sort":"directory","dir":"asc","page":1,"pageSize":25}');
  });

  it("says when the rules cannot be read", async () => {
    const api = { projects: vi.fn(async () => ({ projects: [] })), rules: vi.fn(async () => { throw new Error("HTTP 500"); }), setRule: vi.fn(), removeRule: vi.fn() } as unknown as BrainApi;
    render(<DirectoryRules api={api} reporters={REPORTERS} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the directories of laptop (HTTP 500)");
  });
});
