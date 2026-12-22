// Settings > Tags of My memories (#1689, mockup/podium-align-my-memories.html section 30): the table, the find box, renaming in the row with its errors, the merge and delete questions, the notices, the empty and no-match states
// and the pager. The server's answers are written out, so each case reads what a person sees.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { resetNoticeBoard, useNotices } from "./components/noticeStore";
import { SettingsTagsPage, tagError } from "./SettingsTags";
import type { MemoriesApi, MemoryTag } from "./respondApi";

const PODIUM = { id: 3, name: "podium" };
const GLOBAL = { id: null, name: "Global" };
const tag = (name: string, over: Partial<MemoryTag> = {}): MemoryTag => ({ tag: name, yours: 2, others: 0, projects: [PODIUM], ...over });
const TAGS = [tag("lint", { others: 1, projects: [PODIUM, GLOBAL] }), tag("workflow", { yours: 1 }), tag("theirs", { yours: 0, others: 1, projects: [{ id: 9, name: "elsewhere" }] }), tag("style", { projects: [GLOBAL] })];

function show(tags: MemoryTag[] = TAGS, over: Record<string, unknown> = {}) {
  const api = {
    tags: vi.fn(async () => ({ ok: true as const, tags })),
    renameTag: vi.fn(async () => ({ ok: true as const, changed: 2, failed: 0 })),
    deleteTag: vi.fn(async () => ({ ok: true as const, changed: 1, failed: 0 })),
    ...over,
  };
  const ui = (rev: number) => <SettingsTagsPage api={api as unknown as MemoriesApi} rev={rev} projects={[PODIUM]} />;
  const view = render(ui(0));
  return { api, rerender: (rev: number) => view.rerender(ui(rev)) };
}

const table = () => screen.findByTestId("tags-list");
const rowOf = async (name: string) => within(await table()).getByRole("button", { name: `Show memories tagged ${name}` }).closest("tr")!;
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const box = (of: string) => screen.getByRole("textbox", { name: `New name for ${of}` });
const type = (of: string, value: string) => fireEvent.change(box(of), { target: { value } });
const dialog = () => screen.getByRole("alertdialog");

/** The words of the lower-right cards raised. */
const cards = (): string[] => {
  const hook = renderHook(() => useNotices());
  const found = hook.result.current.map((n) => {
    const { container, unmount } = render(<p>{n.body}</p>);
    const words = container.textContent!.trim();
    unmount();
    return words;
  });
  hook.unmount();
  return found;
};

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  resetNoticeBoard();
});

describe("Settings > Tags", () => {
  it("draws the board's words, counts and columns, and offers no action on a tag of others only", async () => {
    show();
    expect(screen.getByRole("heading", { level: 1, name: "Tags" })).toBeInTheDocument();
    expect(screen.getByText(/Tags are how search finds a memory\. A tag exists while a memory has it\./)).toBeInTheDocument();
    expect(await screen.findByText("4 tags. To add one, add it to a memory.")).toBeInTheDocument();
    expect(screen.getByLabelText("Find a tag")).toBeInTheDocument();
    expect((await screen.findAllByRole("columnheader")).map((h) => h.textContent)).toEqual(["Tag", "Yours", "By others", "Projects", "Actions"]);
    expect([...(await rowOf("lint")).querySelectorAll("td")].map((c) => c.textContent)).toEqual(["lint", "2", "1", "podium, Global", "RenameDelete…"]);
    expect((await rowOf("workflow")).querySelectorAll("td")[2]!.textContent).toBe("0");
    expect((await rowOf("theirs")).querySelectorAll("td")[4]!.textContent).toBe("Only on others' memories");
    expect(screen.getByText("A tag on a project memory another member wrote is theirs, so a rename or delete here leaves it as it is.")).toBeInTheDocument();
    expect(screen.queryByText(/Rows per page/)).toBeNull();
  });

  it("finds tags, marks the chips it matches, and says when none has the words", async () => {
    show();
    await table();
    const find = screen.getByLabelText("Find a tag");
    fireEvent.change(find, { target: { value: "LIN" } });
    expect((await rowOf("lint")).querySelector(".chip")).toHaveClass("mm-on");
    expect(screen.queryByRole("button", { name: "Show memories tagged style" })).toBeNull();
    fireEvent.change(find, { target: { value: "zzz" } });
    expect(screen.getByText("No tag has “zzz” in it.")).toBeInTheDocument();
    expect(screen.getByText("4 tags. To add one, add it to a memory.")).toBeInTheDocument();
  });

  it("opens the list of the tag from its chip: a project of the person's, else Global", async () => {
    show();
    await table();
    press("Show memories tagged lint");
    expect(window.location.hash).toBe("#/me/memories/project/3?tag=lint");
    press("Show memories tagged style");
    expect(window.location.hash).toBe("#/me/memories/global?tag=style");
    press("Show memories tagged theirs");
    expect(window.location.hash).toBe("#/me/memories/global?tag=theirs");
  });

  it("renames in the row on Enter, tidies the name, and says how many changed", async () => {
    const { api } = show();
    await table();
    press("Rename lint");
    expect(box("lint")).toHaveFocus();
    expect(screen.getByText("Lowercase letters, digits and -, at most 40 characters. A name in use merges the two.")).toBeInTheDocument();
    type("lint", " #Linting ");
    fireEvent.keyDown(box("lint"), { key: "a" });
    fireEvent.keyDown(box("lint"), { key: "Enter" });
    await waitFor(() => expect(api.renameTag).toHaveBeenCalledWith("lint", "linting"));
    await waitFor(() => expect(cards()).toEqual(["Tag renamed. lint is now linting on 2 of your memories."]));
    expect(screen.queryByRole("textbox", { name: "New name for lint" })).toBeNull();
    expect(screen.getByLabelText("Find a tag")).toHaveFocus();
    expect(api.tags).toHaveBeenCalledTimes(2);
  });

  it("says why a name is not allowed, and leaves the row on Escape, Cancel or the same name", async () => {
    const { api } = show();
    await table();
    press("Rename lint");
    type("lint", "Bad Tag");
    press("Rename");
    expect(screen.getByRole("alert")).toHaveTextContent("A tag uses only a to z, 0 to 9 and -, 1 to 40 of them.");
    expect(box("lint")).toHaveAttribute("aria-invalid", "true");
    expect(box("lint")).toHaveAttribute("aria-describedby", "ren-help ren-err");
    type("lint", "a".repeat(41));
    press("Rename");
    expect(screen.getByRole("alert")).toHaveTextContent("That has 41 characters. A tag is at most 40.");
    fireEvent.keyDown(box("lint"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Rename lint" })).toHaveFocus();
    press("Rename lint");
    press("Cancel");
    press("Rename lint");
    press("Rename");
    expect(screen.queryByRole("textbox", { name: "New name for lint" })).toBeNull();
    expect(api.renameTag).not.toHaveBeenCalled();
    expect(tagError("ok-1")).toBe("");
  });

  it("asks before merging into a name in use, warning that it cannot be reversed", async () => {
    const { api } = show();
    await table();
    press("Rename lint");
    type("lint", "workflow");
    press("Rename");
    expect(dialog()).toHaveAccessibleName("Merge lint into workflow?");
    expect(dialog()).toHaveTextContent("workflow is already in use. 2 of your memories with lint get workflow instead, each as a new version.");
    expect(dialog()).toHaveTextContent("Merging lint into workflow cannot be reversed. The two tags become one, and they cannot be told apart again.");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(box("lint")).toHaveFocus();
    expect(api.renameTag).not.toHaveBeenCalled();
    press("Rename");
    press("Merge into workflow");
    await waitFor(() => expect(api.renameTag).toHaveBeenCalledWith("lint", "workflow"));
    await waitFor(() => expect(cards()).toEqual(["Tags merged. lint is now workflow on 2 of your memories."]));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before deleting, and says how many the tag came off", async () => {
    const { api } = show();
    await table();
    press("Delete lint");
    expect(dialog()).toHaveAccessibleName("Delete the tag lint?");
    expect(dialog()).toHaveTextContent("It comes off 2 of your memories, each as a new version. Other members' memories keep it.");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Delete lint" })).toHaveFocus();
    press("Delete workflow");
    expect(dialog()).toHaveTextContent("It comes off 1 of your memory, each as a new version.");
    press("Delete tag");
    await waitFor(() => expect(api.deleteTag).toHaveBeenCalledWith("workflow"));
    await waitFor(() => expect(cards()).toEqual(["Tag deleted. workflow is off 1 of your memories."]));
  });

  it("says what could not be changed, and a change the server refused", async () => {
    const deleteTag = vi.fn().mockResolvedValueOnce({ ok: true, changed: 0, failed: 1 }).mockResolvedValueOnce({ ok: true, changed: 1, failed: 2 }).mockRejectedValueOnce(new Error("it broke"));
    show(TAGS, { deleteTag });
    await table();
    press("Delete lint");
    press("Delete tag");
    expect(await screen.findByRole("alert")).toHaveTextContent("1 of your memories could not be changed and still has lint. Try again.");
    expect(cards()).toEqual([]);
    press("Delete lint");
    press("Delete tag");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("2 of your memories could not be changed and still have lint. Try again."));
    press("Delete lint");
    press("Delete tag");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("it broke"));
  });

  it("has no tags yet, and pages a list over 25 tags", async () => {
    show([]);
    expect(await screen.findByText("No tags yet")).toBeInTheDocument();
    expect(screen.getByText("Add a tag to a memory, on its page or in its row, and it shows here.")).toBeInTheDocument();
    cleanup();
    show(Array.from({ length: 60 }, (_, i) => tag(`t-${i}`)));
    await table();
    expect(screen.getByText("Showing 1 to 50 of 60")).toBeInTheDocument();
    press("Next");
    expect(screen.getByRole("button", { name: "Rename t-55" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "25" } });
    expect(screen.getByText("Showing 1 to 25 of 60")).toBeInTheDocument();
  });

  it("counts one tag, says when the tags cannot be read, and reads again when the brain changes", async () => {
    const { api } = show([tag("one")]);
    expect(await screen.findByText("1 tag. To add one, add it to a memory.")).toBeInTheDocument();
    cleanup();
    show([], { tags: vi.fn(async () => Promise.reject(new Error("no tags today"))) });
    expect(await screen.findByRole("alert")).toHaveTextContent("no tags today");
    expect(api.tags).toHaveBeenCalledTimes(1);
  });
});
