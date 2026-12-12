import { describe, expect, it } from "vitest";
import { contentType, findRoot, probeExpression, resolveRequest, summarize } from "./mockup-probe.mjs";

describe("mockup-probe", () => {
  it("finds the repository folder above a mockup by its frontend/ folder", () => {
    const has = (p: unknown) => String(p) === "/r/repo/frontend";
    expect(findRoot("/r/repo/mockup/a.html", has)).toBe("/r/repo");
    expect(findRoot("/r/other/mockup/a.html", has)).toBeNull();
  });

  it("maps a request into the folder and refuses to leave it", () => {
    expect(resolveRequest("/srv/repo", "/mockup/a.html?theme=light")).toBe("/srv/repo/mockup/a.html");
    expect(resolveRequest("/srv/repo", "/../etc/passwd")).toBeNull();
    expect(resolveRequest("/srv/repo", "/%2e%2e/secret")).toBeNull();
    expect(resolveRequest("/srv/repo", "/%E0%A4%A")).toBeNull();
  });

  it("names a content type from the extension", () => {
    expect(contentType("x.html")).toContain("text/html");
    expect(contentType("x.css")).toContain("text/css");
    expect(contentType("x.bin")).toBe("application/octet-stream");
  });

  it("turns the runs into one line per problem, and nothing when the page is clean", () => {
    expect(summarize([{ label: "1440 px dark", result: { scrollers: [], sideways: false } }])).toEqual([]);
    expect(summarize([{ label: "400 px narrow", result: { scrollers: ["NAV.nav"], sideways: true } }])).toEqual([
      "400 px narrow: scrolls inside the page: NAV.nav",
      "400 px narrow: the page scrolls sideways",
    ]);
  });

  it("reads overflow from computed styles in the page", () => {
    expect(probeExpression).toContain("getComputedStyle");
    expect(probeExpression).toContain("scrollWidth");
  });
});
