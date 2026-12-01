import { readFileSync } from "node:fs";
import path from "node:path";
import { serverDir } from "../serverRoot.js";
import { parseNightly } from "../../../plugin/core/versionLabel.js";
import { parseBuild } from "./parseBuild.js";

/** The build in build.json in `dir`: a stand-alone `podiumctl build` writes it, and the container image holds one (#1394). */
export function readBuild(dir: string): string | null {
  try {
    return parseBuild(JSON.parse(readFileSync(path.join(dir, "build.json"), "utf8")).build);
  } catch {
    return null;
  }
}

/** The day of the nightly in build.json in `dir` (#1394, YYYYMMDD): a nightly's source tarball names its day, and `podiumctl build` records it beside the commit. Null for any other build, so a day is never set without a build. */
export function readNightly(dir: string): string | null {
  try {
    const file = JSON.parse(readFileSync(path.join(dir, "build.json"), "utf8"));
    return parseBuild(file.build) === null ? null : parseNightly(file.nightly);
  } catch {
    return null;
  }
}

let cached: string | null | undefined;
let cachedNightly: string | null | undefined;

/** The server's own build, from server/build.json (the same relative path from src/ and dist/). */
export function serverBuild(): string | null {
  if (cached !== undefined) return cached;
  cached = readBuild(serverDir(import.meta.url));
  return cached;
}

/** The day of the nightly this server is, from server/build.json; null for any other build. */
export function serverNightly(): string | null {
  if (cachedNightly !== undefined) return cachedNightly;
  cachedNightly = readNightly(serverDir(import.meta.url));
  return cachedNightly;
}
