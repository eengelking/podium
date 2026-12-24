import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Label, labelOf, reporterVersionLabel } from "./versionLabel";
import { versionNote } from "./components/SessionCard";
import { Version } from "./admin/ReportersTab";

afterEach(cleanup);

describe("the version label in the console (#1394)", () => {
  it("is the number alone for a release, and for a server that sends no build", () => {
    expect(labelOf({ version: "1.8.0" })).toBe("1.8.0");
    expect(labelOf({ version: "1.8.0", build: null, nightly: null })).toBe("1.8.0");
  });

  it("names a development build, local edits and a nightly", () => {
    expect(labelOf({ version: "1.8.0", build: "a1b2c3d4" })).toBe("1.8.0-dev+a1b2c3d4");
    expect(labelOf({ version: "1.8.0", build: "a1b2c3d4-dirty" })).toBe("1.8.0-dev+a1b2c3d4.dirty");
    expect(labelOf({ version: "1.8.0", build: "a1b2c3d4", nightly: "20261201" })).toBe("1.8.0-nightly.20261201+a1b2c3d4");
  });

  it("breaks before the suffix and the plus sign and keeps the text whole", () => {
    const { container } = render(<span><Label text="1.8.0-nightly.20261201+a1b2c3d4" /></span>);
    expect(container.querySelectorAll("wbr")).toHaveLength(2);
    expect(container.textContent).toBe("1.8.0-nightly.20261201+a1b2c3d4");
  });

  it("labels a session's reporter, and none for a session with no reporter version", () => {
    expect(reporterVersionLabel({ reporterVersion: null, reporterBuild: "a1b2c3d4" })).toBeNull();
    expect(reporterVersionLabel({ reporterVersion: "1.8.0", reporterBuild: "a1b2c3d4", reporterNightly: "20261201" })).toBe("1.8.0-nightly.20261201+a1b2c3d4");
  });

  it("keeps the number alone in the card's chip and uses the label in the cell and the note", () => {
    const note = versionNote({ compat: "newer", reporterName: "podium-reporter-claudecode", reporterVersion: "1.9.0", reporterBuild: "a1b2c3d4", reporterNightly: null });
    expect(note!.chip).toBe("reporter 1.9.0 · upgrade server");
    expect(note!.label).toBe("1.9.0-dev+a1b2c3d4 · upgrade server");
    expect(note!.text).toContain("(podium-reporter-claudecode 1.9.0-dev+a1b2c3d4)");
    const old = versionNote({ compat: "outdated", reporterName: "podium-reporter-claudecode", reporterVersion: "0.1.0" });
    expect(old!.text).toContain("(podium-reporter-claudecode 0.1.0)");
  });

  it("shows the label in a reporter's version cell", () => {
    const { container } = render(<Version r={{ version: "1.8.0", build: "a1b2c3d4", nightly: null, compat: "ok", reporterName: "podium-reporter-claudecode" }} />);
    expect(container.querySelector(".mono")!.textContent).toBe("1.8.0-dev+a1b2c3d4");
  });
});
