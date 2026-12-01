import { readFileSync } from "node:fs";
import path from "node:path";
import { serverDir } from "../serverRoot.js";
import { parseBuild } from "./parseBuild.js";

/** The build in build.json in `dir`: a stand-alone `podiumctl build` writes it, and the container image holds one (#1394). */
export function readBuild(dir: string): string | null {
  try {
    return parseBuild(JSON.parse(readFileSync(path.join(dir, "build.json"), "utf8")).build);
  } catch {
    return null;
  }
}

let cached: string | null | undefined;

/** The server's own build, from server/build.json (the same relative path from src/ and dist/). */
export function serverBuild(): string | null {
  if (cached !== undefined) return cached;
  cached = readBuild(serverDir(import.meta.url));
  return cached;
}
