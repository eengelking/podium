import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { RailFoot } from "./Rail";

afterEach(cleanup);

const rows = (c: HTMLElement) => [...c.querySelectorAll(".rail-foot > span")].map((r) => r.textContent);

describe("RailFoot (#400, #1394)", () => {
  it("is the links, the version and the copyright, each on its own row, on a release", () => {
    const { container } = render(<RailFoot version="1.1.0" build={null} />);
    expect(rows(container)).toEqual(["Theme credits · License", "Podium v1.1.0", "© 2026 Ed Engelking"]);
  });

  it("puts the kind of build and its commit into the one version row, with no Dev row", () => {
    const { container } = render(<RailFoot version="1.1.0" build="a1b2c3d4" />);
    expect(rows(container)).toEqual(["Theme credits · License", "Podium v1.1.0-dev+a1b2c3d4", "© 2026 Ed Engelking"]);
    expect(container.textContent).not.toContain("Dev:");
  });

  it("marks local edits as .dirty after the commit", () => {
    const { container } = render(<RailFoot version="1.1.0" build="a1b2c3d4-dirty" />);
    expect(rows(container)[1]).toBe("Podium v1.1.0-dev+a1b2c3d4.dirty");
  });

  it("names a nightly and its day", () => {
    const { container } = render(<RailFoot version="1.1.0" build="a1b2c3d4" nightly="20261201" />);
    expect(rows(container)[1]).toBe("Podium v1.1.0-nightly.20261201+a1b2c3d4");
  });

  it("allows a break before the suffix and before the plus sign", () => {
    const { container } = render(<RailFoot version="1.1.0" build="a1b2c3d4" nightly="20261201" />);
    expect(container.querySelectorAll(".rail-foot wbr")).toHaveLength(2);
  });

  it("leaves the version row out when the version is not known, as before", () => {
    for (const version of [null, "unknown"]) {
      const { container } = render(<RailFoot version={version} build="a1b2c3d4" />);
      expect(rows(container)).toEqual(["Theme credits · License", "© 2026 Ed Engelking"]);
      cleanup();
    }
  });

  it("takes a class for the narrow Admin layout", () => {
    const { container } = render(<RailFoot version="1.1.0" build={null} className="afoot-narrow" />);
    expect(container.querySelector("footer")).toHaveClass("rail-foot", "afoot-narrow");
  });
});
