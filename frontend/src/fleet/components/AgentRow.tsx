import { forwardRef } from "react";
import { fmtDur, fmtPct, fmtTok } from "../format";
import { agentElapsedSec, agentTokens, COST_HINT_AGENT, TOKENS_HINT, type Guide } from "../logic";
import type { AgentView, BackgroundWait } from "../types";
import { BlowBadge, Cost, ContextBar, cssVar, EffortMeter, FAMILY_COLOR, ModelChip, StatusChip } from "./Chips";

function Indent({ guides }: { guides: Guide[] }) {
  if (!guides.length) return null;
  return (
    <span className="indent" aria-hidden="true">
      {guides.map((g, i) => {
        const own = i === guides.length - 1;
        const cls = g === "last" ? "last" : g === "blank" ? "blank" : own ? "tee" : "";
        return <s key={i} className={cls} />;
      })}
    </span>
  );
}

export const AgentRow = forwardRef<HTMLButtonElement, {
  a: AgentView;
  guides: Guide[];
  now: number;
  selected: boolean;
  flash: boolean;
  delegating?: string;
  /** What the agent waits on once its turn has ended on work of its own (#1267), from `agentWait`. */
  waiting?: BackgroundWait | undefined;
  /** Whether the session's harness reports a context size and an effort level (#944); false leaves that column out of the row. */
  context?: boolean;
  effort?: boolean;
  onSelect: (id: string) => void;
}>(function AgentRow({ a, guides, now, selected, flash, delegating, waiting, context = true, effort = true, onSelect }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={`trow${flash ? " flash" : ""}${context ? "" : " no-ctx"}${effort ? "" : " no-eff"}`}
      id={`row-${a.id}`}
      aria-current={selected}
      onClick={() => onSelect(a.id)}
      data-agent={a.id}
    >
      <div className="nm">
        <Indent guides={guides} />
        <span
          className={`a ${a.status === "aborted" ? "done" : a.status}${a.kind === "fork" ? " fork" : ""}`}
          style={cssVar(FAMILY_COLOR[a.modelFamily])}
          aria-hidden="true"
        />
        <span className="tx" title={`${a.description} · ${a.kind === "fork" ? "fork" : a.type}`}>
          <b>{a.description}</b>
          <em>{a.kind === "fork" ? "fork" : a.type}</em>
          {a.failure && <em className="rowerr">{a.failure.class}</em>}
        </span>
      </div>
      <div className="cell">
        <ModelChip family={a.modelFamily} model={a.model} label={a.modelLabel} />
      </div>
      {effort && (
        <div className="cell">
          <EffortMeter effort={a.effort} />
        </div>
      )}
      {context && (
        <div className="ctxc">
          <ContextBar percent={a.context.percent} blowouts={a.blowouts} />
          <span>{fmtPct(a.context.percent)}</span>
          <BlowBadge n={a.blowouts} />
        </div>
      )}
      <div className="num c-tok" title={TOKENS_HINT}>{fmtTok(agentTokens(a))}</div>
      <div className="num" title={COST_HINT_AGENT}><Cost usd={a.costUsdEst} family={a.modelFamily} /></div>
      <div className="num">{fmtDur(agentElapsedSec(a, now))}</div>
      <div className="cell">
        <StatusChip status={a.status} delegating={delegating} background={waiting} />
      </div>
    </button>
  );
});
