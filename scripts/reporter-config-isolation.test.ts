// A script that starts a throwaway server and a real session must name that server's reporter config, so the
// newest ~/.podium/reporter-config-*.pem is never taken and nothing reaches the real server (#930).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

const read = (name: string): string => readFileSync(path.join(__dirname, name), "utf8");

describe("scripts that run a real session name their own reporter config (#930)", () => {
  test("podium-live-recording.sh puts PODIUM_REPORTER_CONFIG in the session's settings env", () => {
    expect(read("podium-live-recording.sh")).toMatch(/"env": \{ "PODIUM_REPORTER_CONFIG": "\$dir\/reporter-config\.pem" \}/);
  });

  test("podium-peers-e2e.sh gives each session a scratch HOME and PODIUM_REPORTER_CONFIG", () => {
    const text = read("podium-peers-e2e.sh");
    expect(text).toContain("export HOME='$CLAUDE_HOME'");
    expect(text).toContain("PODIUM_REPORTER_CONFIG='$CONFIG_FILE'; claude");
    expect(text).toContain("except .podium");
  });
});
