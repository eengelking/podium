// How the console shows a version (#1394, DECISIONS 84): the label from plugin/core/versionLabel.ts, with a break allowed before the
// suffix and before the plus sign, so a long label wraps in a narrow footer or cell and never widens it.
import { Fragment } from "react";
import { versionLabel } from "../../../plugin/core/versionLabel";

/** The label of a version and the build and nightly day beside it, where any of them may be absent (a server that predates them). */
export function labelOf(o: { version: string; build?: string | null; nightly?: string | null }): string {
  return versionLabel(o.version, o.build, o.nightly);
}

/** A label as text with a place to break before `-dev`, `-nightly…` and `+commit`; the text is the label unchanged. */
export function Label({ text }: { text: string }) {
  const parts = text.split(/(?=[-+])/);
  return (
    <span className="vlabel">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && <wbr />}
          {p}
        </Fragment>
      ))}
    </span>
  );
}

/** The label of the reporter a session reports with; null when it has none (Claude Code settings hooks, or a session too old to say). */
export function reporterVersionLabel(s: { reporterVersion: string | null; reporterBuild?: string | null; reporterNightly?: string | null }): string | null {
  return s.reporterVersion === null ? null : versionLabel(s.reporterVersion, s.reporterBuild, s.reporterNightly);
}
