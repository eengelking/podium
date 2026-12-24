// #1684: the pager's words, and the one rule for when a list has a pager at all.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pager, ShowingAll } from "./Pager";

afterEach(cleanup);

const draw = (total: number, page = 1, onPage = vi.fn()) => ({ onPage, ...render(<Pager id="t" page={page} pageSize={25} total={total} onPage={onPage} onSize={vi.fn()} />) });

describe("the pager", () => {
  it("is not drawn for a list of 25 rows or fewer", () => {
    for (const total of [0, 1, 25]) {
      const { container } = draw(total);
      expect(container).toBeEmptyDOMElement();
      cleanup();
    }
  });

  it("is drawn at 26 rows, and says Back and Next", () => {
    const { onPage } = draw(26, 2);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 26 to 26 of 26");
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Previous" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onPage).toHaveBeenCalledWith(1);
  });

  it("sends a list that shrank under a later page back to the first", () => {
    const { onPage } = draw(25, 2);
    expect(onPage).toHaveBeenCalledWith(1);
  });

  it("leaves the page alone while a list is still loading", () => {
    const { onPage } = draw(0, 2);
    expect(onPage).not.toHaveBeenCalled();
  });

  it("shows the count of a list that is not paged by the same rule", () => {
    const { container, rerender } = render(<ShowingAll count={25} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ShowingAll count={26} />);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 1 to 26 of 26");
  });
});
