// How to update each harness's reporter (#967). The sentence is the server's too (it refuses a brain call with it, #1394), so it is
// written once, beside the reporters' wire names.
import { reporterKind } from "../../../server/src/fleet/reporterNames";

export { reporterKind, updateSentence } from "../../../server/src/fleet/reporterNames";

/** The shorter form for the Admin list, where the reporter's name is already beside it. */
export function updateHint(name: string): string {
  switch (reporterKind(name)) {
    case "claudecode":
      return "Update the Claude Code reporter.";
    case "opencode":
      return "Update the OpenCode reporter.";
    default:
      return `Update ${name}.`;
  }
}
