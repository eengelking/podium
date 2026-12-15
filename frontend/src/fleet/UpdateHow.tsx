import { OPENCODE_RESTART, type SetupHarness } from "./pluginOptions";

/**
 * How to update podium-reporter on a machine whose reporter is too old to message (#1359): each harness's own steps, only for the harnesses
 * the machine runs (`harnessesToShow`), so an OpenCode person is never told to run `/plugin`. The first reads as the end of the sentence before it.
 */
export function UpdateHow({ harnesses }: { harnesses: readonly SetupHarness[] }) {
  return (
    <>
      {harnesses.map((h, i) => (
        <span key={h}>
          {i ? " In " : "in "}
          {h === "opencode" ? (
            <>
              OpenCode there, run <span className="mono">opencode plugin update</span>, then <span className="mono">{OPENCODE_RESTART}</span>.
            </>
          ) : (
            <>
              Claude Code there, run <span className="mono">/plugin</span>, pick podium-reporter on the Installed tab and choose Update now.
            </>
          )}
        </span>
      ))}
    </>
  );
}
