import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { contentType, findRoot, main, probe, probeExpression, resolveRequest, serve, summarize } from "./mockup-probe.mjs";

/** A repository stand-in: a frontend/ folder and a mockup/ folder with one page. */
function repo(html = "<title>hello page</title>") {
  const dir = mkdtempSync(join(tmpdir(), "mockup-probe-test-"));
  mkdirSync(join(dir, "frontend"));
  mkdirSync(join(dir, "mockup"));
  writeFileSync(join(dir, "mockup", "p.html"), html);
  return dir;
}

/** A stand-in for the browser that fetches the page itself and says what it found. */
const fetchingShoot = (scrollers: string[] = [], sideways = false) => async (url: string) => {
  const r = await fetch(url);
  const text = await r.text();
  return { scrollers: r.status === 200 && text.includes("hello page") ? scrollers : ["PAGE-NOT-SERVED"], sideways };
};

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
    expect(resolveRequest("/srv/repo", "/a%00b")).toBeNull();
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

  it("serves a file inside the folder and answers 404 for anything else", async () => {
    const dir = repo();
    const server = await serve(dir);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const ok = await fetch(`${base}/mockup/p.html`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toContain("text/html");
      expect(await ok.text()).toContain("hello page");
      expect((await fetch(`${base}/mockup/missing.html`)).status).toBe(404);
      expect((await fetch(`${base}/mockup`)).status).toBe(404); // a folder
      expect((await fetch(`${base}/%E0%A4%A`)).status).toBe(404); // a malformed escape does not stop the server
      expect((await fetch(`${base}/mockup/p.html`)).status).toBe(200);
    } finally {
      server.close();
    }
  });

  it("looks at the page three ways and reports what scrolls", async () => {
    const dir = repo();
    const urls: string[] = [];
    const clean = await probe(join(dir, "mockup", "p.html"), join(dir, "shots"), async (url: string, w: number, js: string, out: string) => {
      urls.push(`${w} ${url.split("/mockup/")[1]} ${out.split("/").pop()}`);
      return fetchingShoot()(url);
    });
    expect(clean.problems).toEqual([]);
    expect(urls).toEqual(["1440 p.html p-1.png", "1440 p.html?theme=light p-2.png", "400 p.html?theme=light&w=narrow p-3.png"]);
    const bad = await probe(join(dir, "mockup", "p.html"), join(dir, "shots"), fetchingShoot(["DIV.apage"], true));
    expect(bad.problems).toHaveLength(6);
    expect((await probe(join(tmpdir(), "no-such-folder", "x.html"), "/unused")).error).toContain("no folder with frontend/");
  });

  it("runs from the command line: help, a missing file, a folder with no repository, a clean page and a page that scrolls", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await main([])).toBe(1);
      expect(await main(["--help"])).toBe(0);
      expect(log.mock.calls.flat().join("\n")).toContain("mockup-probe");
      expect(await main(["/no/such/page.html"])).toBe(2);
      const lone = mkdtempSync(join(tmpdir(), "mockup-probe-lone-"));
      writeFileSync(join(lone, "x.html"), "x");
      expect(await main([join(lone, "x.html")])).toBe(2);
      const dir = repo();
      expect(await main([join(dir, "mockup", "p.html"), "--shots", join(dir, "s")], fetchingShoot())).toBe(0);
      expect(log.mock.calls.flat().join("\n")).toContain("OK: no scroller inside the page");
      expect(await main([join(dir, "mockup", "p.html"), "--shots", join(dir, "s2")], fetchingShoot(["NAV.nav"]))).toBe(1);
      expect(log.mock.calls.flat().join("\n")).toContain("scrolls inside the page: NAV.nav");
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  });
});
