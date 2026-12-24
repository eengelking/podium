// The labels every test container, volume, network and image carries (#1619): the issue, the branch and the worktree, so a cleanup can tell whose
// an object is. scripts/container-labels.mjs derives them; scripts/podman-sweep.mjs reads them. The last test holds every script that creates an
// object to carry the issue label, with `# label-ok: <why>` as the way out for one that cannot.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { issueOf, labelArgs, labelsFor, readCheckout, run, shellOf } from "./container-labels.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));

describe("issueOf", () => {
  it("reads the number from an issue, review or hotfix branch", () => {
    expect(issueOf("issue/1408-brain-sync")).toBe("1408");
    expect(issueOf("review/1611-chat")).toBe("1611");
    expect(issueOf("hotfix/12-x")).toBe("12");
  });
  it("is none when the branch has no number", () => {
    for (const b of ["development", "main", "release-prep/1.8.0", "feat/chat-redesign-mockup", "issue/slug-only", "", undefined]) expect(issueOf(b)).toBe("none");
  });
  it("lets PODIUM_ISSUE override it, and ignores a value that is not a number or none", () => {
    expect(issueOf("issue/1-a", { PODIUM_ISSUE: "77" })).toBe("77");
    expect(issueOf("main", { PODIUM_ISSUE: "none" })).toBe("none");
    expect(issueOf("issue/5-a", { PODIUM_ISSUE: "x y" })).toBe("5");
    expect(issueOf("issue/5-a", { PODIUM_ISSUE: "" })).toBe("5");
  });
});

describe("labelsFor and the forms of it", () => {
  const l = labelsFor({ branch: "issue/1619-container-labels", worktree: "/w/issue-1619-container-labels", env: {} });
  it("has the three labels", () => {
    expect(l).toEqual({ "dev.podium.issue": "1619", "dev.podium.branch": "issue/1619-container-labels", "dev.podium.worktree": "/w/issue-1619-container-labels" });
  });
  it("prints --label arguments, one per word", () => {
    expect(labelArgs(l)).toEqual(["--label", "dev.podium.issue=1619", "--label", "dev.podium.branch=issue/1619-container-labels", "--label", "dev.podium.worktree=/w/issue-1619-container-labels"]);
  });
  it("prints a bash array that survives a quote in a path", () => {
    const sh = shellOf({ ...l, "dev.podium.worktree": "/w/it's here" });
    const r = spawnSync("bash", ["-c", `${sh}\nprintf '%s\\n' "\${PODIUM_LABELS[@]}" "$PODIUM_ISSUE"`], { encoding: "utf8" });
    expect(r.stdout.trim().split("\n")).toEqual(["--label", "dev.podium.issue=1619", "--label", "dev.podium.branch=issue/1619-container-labels", "--label", "dev.podium.worktree=/w/it's here", "1619"]);
  });
});

describe("the command", () => {
  const out: string[] = [];
  const o = (s: string) => void out.push(s);
  it("writes to stdout when it is given no output function", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(run(["--issue"], { env: { PODIUM_ISSUE: "7" } })).toBe(0);
      expect(write).toHaveBeenCalledWith("7\n");
    } finally {
      write.mockRestore();
    }
  });
  it("prints the shell and json forms, and --cwd reads another checkout", () => {
    out.length = 0;
    expect(run(["--shell", "--cwd", SCRIPTS], { out: o, env: {} })).toBe(0);
    expect(out[0]).toMatch(/^PODIUM_LABELS=\(.*\)\nPODIUM_ISSUE=/);
    out.length = 0;
    expect(run(["--json"], { out: o, env: { PODIUM_ISSUE: "5" } })).toBe(0);
    expect(JSON.parse(out[0])["dev.podium.issue"]).toBe("5");
  });
  it("gives a folder that is not a git checkout branch none and itself as its worktree", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "labels-")));
    try {
      expect(readCheckout(dir)).toEqual({ branch: "none", worktree: dir });
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
  it("--help says what it prints", () => {
    expect(run(["--help"], { out: o })).toBe(0);
    expect(out.join("\n")).toMatch(/--shell/);
  });
  it("prints this checkout's labels with the worktree path and the env override", () => {
    out.length = 0;
    expect(run(["--flags"], { out: o, env: { PODIUM_ISSUE: "42" } })).toBe(0);
    expect(out[0]).toContain("--label dev.podium.issue=42");
    expect(out[0]).toContain("dev.podium.worktree=/");
  });
  it("rejects an unknown option", () => {
    expect(() => run(["--nope"], { out: o })).toThrow(/unknown/);
  });
});

describe("every script that creates a container, volume, network or image labels it with the issue (#1619)", () => {
  // `podman|docker|$E|"$engine"|engine` followed by run, create, build, volume create or network create. Comment lines are skipped.
  const CREATE = /(?:\bpodman|\bdocker|\$E|\$\{?engine\}?|"\$engine"|"\$ENGINE"|\bengine)\s+(?:run|create|build|volume\s+create|network\s+create)\b/;
  const files = readdirSync(SCRIPTS).filter((f) => /\.(sh|mjs)$/.test(f));
  it("finds the scripts it is meant to guard", () => {
    const found = files.filter((f) => readFileSync(join(SCRIPTS, f), "utf8").split("\n").some((l) => CREATE.test(l) && !l.trim().startsWith("#")));
    expect(found).toEqual(expect.arrayContaining(["e2e-up.sh", "db-servers.sh"]));
  });
  it("has the label on each such command, or `# label-ok: <why>` on its line", () => {
    const bad: string[] = [];
    for (const f of files) {
      const lines = readFileSync(join(SCRIPTS, f), "utf8").split("\n");
      lines.forEach((l, i) => {
        if (l.trim().startsWith("#") || /^\s*(say|echo|fail)\b/.test(l) || !CREATE.test(l)) return;
        // The command can go on over a few lines with a trailing backslash; look at it whole, and at the line above for a label-ok note.
        let cmd = l;
        for (let j = i; /\\\s*$/.test(lines[j] ?? "") && j < i + 6; j++) cmd += `\n${lines[j + 1] ?? ""}`;
        const ok = /dev\.podium\.issue|PODIUM_LABELS|label-ok:/.test(cmd) || /label-ok:/.test(lines[i - 1] ?? "");
        if (!ok) bad.push(`${f}:${i + 1}: ${l.trim()}`);
      });
    }
    expect(bad, "a podman create with no dev.podium.issue label (add ${PODIUM_LABELS[@]} or `# label-ok: why`)").toEqual([]);
  });
  it("would fail on a script that adds one with no label", () => {
    const line = '  "$engine" run -d --name x img';
    expect(CREATE.test(line)).toBe(true);
    expect(/dev\.podium\.issue|PODIUM_LABELS|label-ok:/.test(line)).toBe(false);
  });
});
