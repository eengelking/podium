import { fmtDur, fmtPct, fmtTok } from "../format";
import { COST_HINT_ORCHESTRATOR, orchestratorCostUsd, sessionElapsedSec, TOKENS_HINT } from "../logic";
import type { SessionView } from "../types";
import { reporterBelow, SkillChips, ToolChips } from "./AgentDetail";
import { backgroundOf, BlowBadge, CompBadge, Cost, ContextBar, EffortMeter, GitLine, ModelChip, StatusChip } from "./Chips";
import { IconBack } from "./Icons";
import { HarnessContext } from "../harnessContext";
import { harnessOfSession } from "../harness";
import { ActivityFeed } from "./ActivityFeed";
import { MAIN_LOOP } from "../../../../plugin/core/protocol";
import { HOOKS_NOTE, versionNote } from "./SessionCard";
import { reporterVersionLabel } from "../versionLabel";

/** The side panel for the orchestrator's own row. Steps, tools and skills come from the report's main loop block, when the reporter sends one. */
export function OrchestratorDetail(props: { s: SessionView; now: number; onBack: () => void; activityFeedOn?: boolean }) {
  const { s, now } = props;
  const { context, effort } = harnessOfSession(s);
  return (
    <>
      <button type="button" className="back" onClick={props.onBack}>
        <IconBack />
        Back to activity
      </button>
      <div className="det">
        <h3>{s.name}</h3>
        <div>
          <StatusChip status={s.status} background={backgroundOf(s)} />
        </div>
        {s.reporter === "hooks" && <div className="note">{HOOKS_NOTE}</div>}
        {versionNote(s) && <div className="note">{versionNote(s)!.text}</div>}
        <dl className="grid2">
          <dt>Role</dt>
          <dd>Orchestrator</dd>
          <dt>Model</dt>
          <dd>
            <ModelChip family={s.modelFamily} model={s.model} label={s.modelLabel} />
          </dd>
          {effort && (
            <>
              <dt>Effort</dt>
              <dd>
                <EffortMeter effort={s.effort} />
              </dd>
            </>
          )}
          {context && (
            <>
              <dt>Context</dt>
              <dd className="mono" style={{ flexWrap: "nowrap" }}>
                <ContextBar percent={s.context.percent} blowouts={s.blowouts.orchestrator} width={90} />
                <span>{fmtPct(s.context.percent)}</span>
                <BlowBadge n={s.blowouts.orchestrator} />
                <CompBadge n={s.compactions} harness={s.harness} />
              </dd>
            </>
          )}
          <dt title={TOKENS_HINT}>Tokens</dt>
          <dd className="mono" title={TOKENS_HINT}>{fmtTok(s.context.tokens)}</dd>
          <dt title={COST_HINT_ORCHESTRATOR}>Est. cost</dt>
          <dd className="mono" title={COST_HINT_ORCHESTRATOR}><Cost usd={orchestratorCostUsd(s)} family={s.modelFamily} /></dd>
          <dt>Time</dt>
          <dd className="mono">{fmtDur(sessionElapsedSec(s, now))}</dd>
          {s.loop && (
            <>
              <dt>Steps</dt>
              <dd className="mono">{s.loop.steps.done} model requests</dd>
            </>
          )}
        </dl>
        {!s.loop && s.status !== "done" && reporterBelow(s, 4) && (
          <div className="note">
            Steps, tools and skills need podium-reporter 0.4.0 or later. This session reports {reporterVersionLabel(s)}. Run claude plugin update podium-reporter@eengelking-marketplace, then /reload-plugins in that session.
          </div>
        )}
        {s.loop && <ToolChips key={s.id} counts={s.loop.toolCounts} calls={s.loop.toolCalls} lastTool={s.loop.lastTool} />}
        {s.loop && <SkillChips skills={s.loop.skills} />}
        <GitLine git={s.git} />
        <HarnessContext.Provider value={s.harness}><ActivityFeed key={`${s.id}:activity`} s={s} loop={MAIN_LOOP} title={`${s.name} · orchestrator`} startedAt={s.startedAt} active={s.status !== "done"} now={now} isMain adminOn={props.activityFeedOn} /></HarnessContext.Provider>
        <div className="note">
          Cost and Tokens are the orchestrator’s own share; the facts bar adds its agents’.
          {s.loop && " Steps, tools and skills are the orchestrator’s own, not its agents’."}
        </div>
      </div>
    </>
  );
}
