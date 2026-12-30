import { useEffect, useRef, type CSSProperties } from "react";
import { fmtDur, fmtPct, fmtTok } from "../format";
import { agentOrder, agentWait,buildTree, COST_HINT_HEADER, COST_HINT_ORCHESTRATOR, delegateText, ORCHESTRATOR_ROW, orchestratorCostUsd, sessionElapsedSec, TOKENS_HINT, treeDepth, type AgentSortKey } from "../logic";
import type { AgentView, SessionView } from "../types";
import { AgentRow } from "./AgentRow";
import { backgroundOf, BlowBadge, Cost, ContextBar, EffortMeter, ModelChip, StatusChip } from "./Chips";
import { IconOrch } from "./Icons";
import { harnessOfSession } from "../harness";

export interface AgentSort {
  key: AgentSortKey | null;
  dir: 1 | -1;
}

const HEADERS: { key: AgentSortKey; label: string; cls?: string }[] = [
  { key: "model", label: "Model" },
  { key: "effort", label: "Effort" },
  { key: "ctx", label: "Context" },
  { key: "tok", label: "Tokens", cls: "num c-tok" },
  { key: "cost", label: "Cost", cls: "num" },
  { key: "time", label: "Time", cls: "num" },
  { key: "status", label: "Status" },
];

export function AgentTree(props: {
  s: SessionView;
  waiting: ReadonlyMap<string, AgentView[]>;
  now: number;
  sort: AgentSort;
  onSort: (key: AgentSortKey | null) => void;
  selectedAgent: string | null;
  flashAgent: string | null;
  onSelect: (id: string) => void;
}) {
  const { s, now, sort, waiting } = props;
  // What the session's harness reports decides which columns the table has (#944): one it cannot report is absent from every row, not zero.
  const { context, effort } = harnessOfSession(s);
  const mods = `${context ? "" : " no-ctx"}${effort ? "" : " no-eff"}`;
  const headers = HEADERS.filter((h) => (h.key !== "ctx" || context) && (h.key !== "effort" || effort));
  // A sort orders each parent's children and keeps the tree (#101); with none the rows are in launch order.
  // The sort is the console's, not the session's: one kept from a session whose harness reported a column that this one lacks would order the rows by a column nobody can see.
  const sortKey = sort.key && headers.some((h) => h.key === sort.key) ? sort.key : null;
  const rows = buildTree(s.agents, sortKey ? agentOrder(sortKey, sort.dir, now) : undefined);
  // Each level past the second widens the Task column by one guide, so a deep row keeps as much room for its
  // task as a second-level one; the table scrolls sideways inside its own box (#101).
  const deep = Math.max(0, treeDepth(rows) - 2);
  const nested = s.agents.filter((a) => a.parentId && a.parentId !== a.id && s.agents.some((x) => x.id === a.parentId)).length;
  const delegating = (id: string) => {
    const kids = waiting.get(id);
    return kids ? delegateText(kids) : undefined;
  };
  const flashRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (props.flashAgent && flashRef.current?.scrollIntoView) flashRef.current.scrollIntoView({ block: "center" });
  }, [props.flashAgent]);
  return (
    <section className="sec" aria-label="Agents">
      <div className="sh">
        <h2>Agents</h2>
        <span className="src">
          {sortKey ? (
            <button type="button" className="btn" onClick={() => props.onSort(null)} title="Clear the sort and list the agents in the order they were launched">
              Launch order
            </button>
          ) : (
            `${s.agents.length} launched${nested ? `, ${nested} by other agents` : ""} · click a header to sort`
          )}
        </span>
      </div>
      <div className="tw" style={{ "--deep": deep } as CSSProperties}>
        <div className={`trow hd${mods}`} role="group" aria-label="Sort the agents">
          <div>Task</div>
          {headers.map((h) => {
            const on = sort.key === h.key;
            return (
              <div key={h.key} className={h.cls}>
                <button type="button" aria-pressed={on} onClick={() => props.onSort(h.key)} title={h.key === "tok" ? `Sort by tokens. ${TOKENS_HINT}` : h.key === "cost" ? `Sort by cost. ${COST_HINT_HEADER}` : `Sort by ${h.label.toLowerCase()}`}>
                  {h.label}
                  {on ? (sort.dir > 0 ? " ▲" : " ▼") : ""}
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className={`trow root${mods}`}
          aria-current={props.selectedAgent === ORCHESTRATOR_ROW}
          onClick={() => props.onSelect(ORCHESTRATOR_ROW)}
          data-agent={ORCHESTRATOR_ROW}
        >
          <div className="nm">
            <IconOrch />
            <span className="tx">
              <b>{s.name}</b>
              <em>orchestrator</em>
            </span>
          </div>
          <div className="cell">
            <ModelChip family={s.modelFamily} model={s.model} label={s.modelLabel} />
          </div>
          {effort && (
            <div className="cell">
              <EffortMeter effort={s.effort} />
            </div>
          )}
          {context && (
            <div className="ctxc">
              <ContextBar percent={s.context.percent} blowouts={s.blowouts.orchestrator} />
              <span>{fmtPct(s.context.percent)}</span>
              <BlowBadge n={s.blowouts.orchestrator} />
            </div>
          )}
          <div className="num c-tok" title={TOKENS_HINT}>{fmtTok(s.context.tokens)}</div>
          <div className="num" title={COST_HINT_ORCHESTRATOR}><Cost usd={orchestratorCostUsd(s)} family={s.modelFamily} /></div>
          <div className="num">{fmtDur(sessionElapsedSec(s, now))}</div>
          <div className="cell">
            <StatusChip status={s.status} delegating={delegating(ORCHESTRATOR_ROW)} background={backgroundOf(s)} />
          </div>
        </button>
        {rows.length ? (
          rows.map((r) => (
            <AgentRow
              key={r.agent.id}
              ref={props.flashAgent === r.agent.id ? flashRef : undefined}
              a={r.agent}
              guides={r.guides}
              now={now}
              selected={props.selectedAgent === r.agent.id}
              flash={props.flashAgent === r.agent.id}
              delegating={delegating(r.agent.id)}
              waiting={agentWait(s.agents, r.agent)}
              context={context}
              effort={effort}
              onSelect={props.onSelect}
            />
          ))
        ) : (
          <div className="empty">No agents launched yet.</div>
        )}
      </div>
    </section>
  );
}
