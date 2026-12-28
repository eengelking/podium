import { useLayoutEffect, useRef } from "react";
import { fmtCountdown, fmtDur, fmtPct, fmtTok } from "../format";
import { useRespond } from "../useRespond";
import { respondGate } from "../respond";
import { RespondButton } from "./Respond";
import { agentWait, COST_HINT_SESSION,currentStep, delegateText, dropAtOf, inferredStep, planProgress, sessionCounts, sessionElapsedSec, sessionTokens, TOKENS_HINT, treeOrder } from "../logic";
import type { AgentView, LifecycleConfig, SessionView } from "../types";
import { BlowBadge, CompBadge, ContextBar, Cost, CostSourceNote, cssVar, delegatesOf, EffortMeter, FAMILY_COLOR, GitLine, HarnessBadge, ModelChip, PlanBar, StateIcon, stateKind, type StateKind } from "./Chips";
import { backgroundLead, backgroundStatus, backgroundTitle, toolOfNote, waitLead } from "../waiting";
import { Sparkline } from "./Sparkline";
import { OwnerLine } from "./People";
import { SessionId } from "./SessionId";
import { IconPin } from "./Icons";
import { bandWords } from "../recording";
import { replayersCard, useReplayReads } from "../replayReads";
import { harnessOfSession } from "../harness";
import { updateSentence } from "../reporterUpdate";
import { reporterVersionLabel } from "../versionLabel";

export const HOOKS_NOTE = "Reported by Claude Code settings hooks, not the reporter mod: context, cost, tokens, the plan and which agent launched which are unavailable, so every agent shows under the orchestrator.";

/** What to tell the user when the server places this session's reporter outside the range it supports for that reporter; null when it does not. */
export function versionNote(s: Pick<SessionView, "compat" | "reporterVersion" | "reporterName"> & Partial<Pick<SessionView, "reporterBuild" | "reporterNightly">>): { chip: string; label: string; text: string } | null {
  // The card's chip keeps the number alone (it has no room, and the build does not change whether the version is in range); the cell and the note carry the label (#1394).
  const v = s.reporterVersion ?? "unknown";
  const l = reporterVersionLabel(s) ?? v;
  const name = s.reporterName;
  if (s.compat === "outdated") {
    const how = updateSentence(name);
    return { chip: `reporter ${v} · update`, label: `${l} · update`, text: `This session's reporter (${name} ${l}) is older than the server supports for ${name}. ${how} Reports are still accepted, but newer fields may be missing.` };
  }
  if (s.compat === "newer") return { chip: `reporter ${v} · upgrade server`, label: `${l} · upgrade server`, text: `This session's reporter (${name} ${l}) is newer than the server supports for ${name}. Upgrade the Podium server. Reports are still accepted, but some fields may be ignored.` };
  return null;
}

// The reporter clips a wait note at this many characters (LIMITS.waitNote); a note that long is cut off.
const WAIT_NOTE_LIMIT = 160;

/** The orchestrator page's status band: a plain lead, plus the tool or question as a secondary line when there is one. */
export function waitSummary(s: Pick<SessionView, "waitReason" | "waitNote">): { lead: string; detail: string | null } {
  const note = s.waitNote?.trim() ?? "";
  const tool = toolOfNote(note, s.waitReason);
  const lead = waitLead(s.waitReason, tool);
  if (!note) return { lead, detail: null };
  if (tool) return { lead, detail: `Tool: ${tool}` };
  // Anything else is shown only if it arrived whole; a clipped note would read as the full prompt.
  // Measure the raw note: the clip happens before the trim above.
  return { lead, detail: (s.waitNote?.length ?? 0) >= WAIT_NOTE_LIMIT ? null : note };
}

function riskText(s: SessionView): string {
  const b = s.blowouts;
  return `Context exceeded ${b.total}× (${b.loopsHit} of ${b.loopsTotal} loops). Likely losing context; check for invented details.`;
}

/** A card's pin (#496): whether it is pinned to its place on the wall, and what the button does. */
export interface CardPin {
  on: boolean;
  onToggle: () => void;
}

/** Lays `btn` (a sibling of the card button, absolutely placed in `host`) over `gap`. Offsets, not bounding boxes: a card that is entering is mid-transform, and its box would be scaled. */
function placeOver(host: HTMLElement, gap: HTMLElement, btn: HTMLElement) {
  let left = 0;
  let top = 0;
  for (let el: HTMLElement | null = gap; el && el !== host; el = el.offsetParent as HTMLElement | null) {
    left += el.offsetLeft;
    top += el.offsetTop;
  }
  btn.style.left = `${left}px`;
  btn.style.top = `${top}px`;
}

/**
 * The pin button sits in the card's first row, just before the model, over the empty `.pinslot` the row keeps there.
 * A button cannot nest in the card's own button, so it is a sibling of it, placed from the slot's measured position.
 */
function PinButton({ name, pin }: { name: string; pin: CardPin }) {
  const btn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // The card slot is this button's parent. (Its own ref is not set yet when a child's layout effect runs.)
    const host = btn.current?.parentElement ?? null;
    const place = () => {
      const gap = host?.querySelector<HTMLElement>(".pinslot");
      if (!host || !gap || !btn.current) return;
      placeOver(host, gap, btn.current);
    };
    place();
    if (!host || typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", place);
      return () => window.removeEventListener("resize", place);
    }
    // The gap moves when the model chip's width does, so watch that as well as the card.
    const ro = new ResizeObserver(place);
    ro.observe(host);
    const chip = host.querySelector(".mdl");
    if (chip) ro.observe(chip);
    return () => ro.disconnect();
  }, []);
  return (
    <button ref={btn} type="button" className="pin" aria-pressed={pin.on} aria-label={pin.on ? `Unpin ${name}` : `Pin ${name} to its place on the wall`} title={pin.on ? "Unpin" : "Pin to this place"} onClick={pin.onToggle}>
      <IconPin />
    </button>
  );
}

/**
 * The copy-id button (#759) is a sibling of the card's button, laid over the empty `.sidslot` the path row keeps. The slot takes the button's size,
 * so the row makes room for it, and the button takes the slot's place. The button's size changes with its text ("Copied"), so it is watched.
 */
function CardSessionId({ id }: { id: string }) {
  const btn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const host = btn.current?.parentElement ?? null;
    const place = () => {
      const gap = host?.querySelector<HTMLElement>(".sidslot");
      if (!host || !gap || !btn.current) return;
      gap.style.width = `${btn.current.offsetWidth}px`;
      gap.style.height = `${btn.current.offsetHeight}px`;
      placeOver(host, gap, btn.current);
    };
    place();
    if (!host || typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", place);
      return () => window.removeEventListener("resize", place);
    }
    const ro = new ResizeObserver(place);
    ro.observe(host);
    ro.observe(btn.current!);
    return () => ro.disconnect();
  }, []);
  return <SessionId ref={btn} id={id} />;
}

/** In the people view: the machine label, and whether the card names its owner (not in that owner's own band). */
export interface CardOwner {
  machine: string | null;
  showName: boolean;
}

/**
 * A card's title (#480). Off, the session's name. On, `machine | session` (Silverbolt | Foobar). With no machine name
 * (a reporter with no userName, or older than 0.9.0) it is the session's name, and with no session name it is the machine's.
 */
export function cardTitle(s: SessionView, withMachine: boolean): string {
  return titleParts(s, withMachine).join(" | ") || s.name;
}

function titleParts(s: SessionView, withMachine: boolean): string[] {
  const machine = withMachine ? (s.machine?.name.trim() ?? "") : "";
  return [machine, s.name.trim()].filter(Boolean);
}

/** The card's title text. The pipe between machine and session is its own span so it can have room around it; the text still reads `machine | session`. */
function CardTitle({ s, withMachine }: { s: SessionView; withMachine: boolean }) {
  const [first, second] = titleParts(s, withMachine);
  if (second === undefined) return <>{first ?? s.name}</>;
  return (
    <>
      {first} <span className="tsep">|</span> {second}
    </>
  );
}

/** "Delegating to 2 agents." The one sentence the card, the wall and the orchestrator page's band share (SPEC 8.1). */
function delegatingLead(delegates: readonly AgentView[]): string {
  return `Delegating to ${delegates.length} agent${delegates.length === 1 ? "" : "s"}.`;
}

/** What the status band says. One sentence, the same ones the orchestrator page and the activity feed use. */
export function bandLine(s: SessionView, kind: StateKind, sinceSeen: number, now: number, config: LifecycleConfig, delegates: readonly AgentView[]) {
  if (kind === "deleg") return <span className="bl" title={delegateText(delegates)}>{delegatingLead(delegates)}</span>;
  if (kind === "bg" && s.background) return <span className="bl" title={backgroundTitle(s.background)}>{backgroundLead(s.background)}</span>;
  if (kind === "waiting") return <span className="bl">{waitSummary(s).lead}</span>;
  if (kind === "stale") {
    return (
      <span className="bl">
        Last heartbeat <span className="mono">{fmtDur(sinceSeen)}</span> ago. Goes away in <span className="mono">{fmtCountdown((dropAtOf(s, config) - now) / 1000)}</span>.
      </span>
    );
  }
  return <span className="bl">{kind === "running" ? "Running" : "Done"}</span>;
}

export function SessionCard(props: { s: SessionView; machineTitle?: boolean; now: number; config: LifecycleConfig; entering: boolean; leaving: boolean; onOpen: () => void; onRemove?: () => void; owner?: CardOwner; pin?: CardPin; showHarness?: boolean }) {
  const { s, now, config } = props;
  const respond = useRespond();
  // Respond (#206) sits at the right end of the band. The card is one big button, so it is laid over the band from the slot.
  const gate = respond ? respondGate(s, respond.me, respond.flagsOn) : ({ show: "none" } as const);
  const p = planProgress(s.plan);
  const c = sessionCounts(s);
  const byId = new Map(s.agents.map((a) => [a.id, a]));
  const active = currentStep(s.plan);
  const inferred = active ? null : inferredStep(s.plan);
  const step = active ?? (inferred ? `${inferred.text} (inferred)` : null);
  const risk = s.blowouts.level === 2;
  const vNote = versionNote(s);
  const detached = s.attached === false;
  const delegates = delegatesOf(s);
  const kind = stateKind(s, delegates);
  // The states that want the person (or say the session is lost) get the heavier tint; a calm state a lighter one. The top line is the same thin line on every band.
  const hot = kind === "waiting" || kind === "stale";
  const hooks = s.reporter === "hooks";
  const harness = harnessOfSession(s);
  const cls = `card sc${props.entering ? " enter" : ""}${props.leaving ? " leave" : ""}${risk ? " risk" : ""}${detached ? " detached" : ""}`;
  const sinceSeen = Math.max(0, (now - s.lastSeenAt) / 1000);
  const hasNotes = detached || hooks || vNote !== null;
  // A recording that is capturing is announced on the card, and cannot be closed (#353).
  const recBand = s.recording ? bandWords(s.recording, now) : null;
  // While an Admin replays the recording, its owner's card says so on its second line (#1075). The readers are the signed-in person's own sessions only.
  const replayers = useReplayReads()?.readers(s.id) ?? [];
  // The card is one big button, so Remove sits beside it in a slot rather than inside it.
  return (
    <div className={`card-slot${props.leaving ? " leave" : ""}${props.pin?.on ? " pinned" : ""}${s.status === "stale" && props.onRemove ? " has-remove" : ""}${gate.show !== "none" ? ` has-respond${gate.show === "dimmed" ? " dimmed" : ""}` : ""}`}>
    <button type="button" className={cls} onClick={props.onOpen} disabled={props.leaving} data-session={s.id}>
      {/* Four layers, always in this order (#144): who, what it is doing, cost and health, then the status band. */}
      <div className="z1">
        <div className="h">
          <span className="sd"><StateIcon kind={kind} /></span>
          <span className="nm">
            <CardTitle s={s} withMachine={props.machineTitle === true} />
          </span>
          {props.pin && <span className="pinslot" aria-hidden="true" />}
          <span className="mdl">
            {props.showHarness && <HarnessBadge harness={s.harness} />}
            <ModelChip family={s.modelFamily} model={s.model} label={s.modelLabel} />
            {harness.effort && <EffortMeter effort={s.effort} />}
          </span>
        </div>
        {props.owner && <OwnerLine owner={s.owner} machine={props.owner.machine} showName={props.owner.showName} />}
        <div className="pathrow">
          <div className="path mono" title={s.project}>
            <bdi>{s.project}</bdi>
          </div>
          <span className="sidslot" aria-hidden="true" />
        </div>
        <GitLine git={s.git} />
        {hasNotes && (
          <div className="notes">
            {detached && (
              <span className="chip detached" title="No window is attached to this session. Run claude attach to reopen it.">
                nobody attached
              </span>
            )}
            {detached && s.hideAt !== null && s.hideAt > now && (
              <span className="chip">
                hides in <span className="mono">{fmtCountdown((s.hideAt - now) / 1000)}</span>
              </span>
            )}
            {hooks && (
              <span className="chip" title={HOOKS_NOTE}>
                settings hooks
              </span>
            )}
            {vNote && (
              <span className="chip warn" title={vNote.text}>
                {vNote.chip}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="z2">
        {p ? (
          <div className="plan">
            <div className="t">
              <span>
                {s.plan?.title ?? "Plan"}
                {step ? ` · ${step}` : ""}
              </span>
              <span className="mono">
                {p.done}/{p.total}
              </span>
            </div>
            <PlanBar pct={p.pct} />
          </div>
        ) : (
          <div className="noplan">No plan reported. Agents were launched ad hoc.</div>
        )}
        <div className="crew" aria-label={`${c.running} running, ${c.done} done of ${c.all} agents, the orchestrator included`}>
          {treeOrder(s.agents).map((a) => {
            const parent = a.parentId && a.parentId !== a.id ? byId.get(a.parentId) : undefined;
            const wait = agentWait(s.agents, a);
            return (
              <span
                key={a.id}
                className={`a ${a.status === "aborted" ? "done" : a.status}${a.kind === "fork" ? " fork" : ""}`}
                style={cssVar(FAMILY_COLOR[a.modelFamily])}
                title={`${a.description} · ${wait ? backgroundStatus(wait) : a.status}${parent ? ` · launched by ${parent.description}` : ""}`}
              />
            );
          })}
          <span className="mono cnt">
            {c.running} running · {c.done} done{c.failed ? ` · ${c.failed} failed` : ""}
          </span>
          <Sparkline values={s.series.tokensPerSec} w={72} h={20} />
        </div>
      </div>
      <div className={`z3${harness.context ? "" : " three"}`}>
        <div className="c" title={COST_HINT_SESSION}>
          <span className="k">Cost</span>
          <span className="v mono"><Cost usd={s.costUsd} family={s.modelFamily} /><CostSourceNote s={s} /></span>
        </div>
        <div className="c" title={TOKENS_HINT}>
          <span className="k">Tokens</span>
          <span className="v mono">{hooks ? "—" : fmtTok(sessionTokens(s))}</span>
        </div>
        <div className="c">
          <span className="k">Time</span>
          <span className="v mono">{fmtDur(sessionElapsedSec(s, now))}</span>
        </div>
        {harness.context && (
        <div className={`c ctx${risk ? " hi" : ""}`} title={risk ? riskText(s) : undefined}>
          <span className="k">
            Context
            <BlowBadge n={s.blowouts.total} level={s.blowouts.level} />
            <CompBadge n={s.compactions} harness={s.harness} />
          </span>
          <span className="v mono">{fmtPct(s.context.percent)}</span>
          {s.context.percent !== null && <ContextBar percent={s.context.percent} blowouts={s.blowouts.total} />}
        </div>
        )}
      </div>
      <div className={`band ${kind}${hot ? " hot" : ""}`}>
        <span className="bi"><StateIcon kind={kind} /></span>
        {bandLine(s, kind, sinceSeen, now, config, delegates)}
      </div>
      {recBand && (
        <div className="band recording">
          <span className="dot" aria-hidden="true" />
          <span className="bl">
            {recBand.head}
            <small>{recBand.small}{replayers.length > 0 ? ` ${replayersCard(replayers)}` : ""}</small>
          </span>
        </div>
      )}
    </button>
    {gate.show !== "none" && (
      <div className="respond-bar">
        <RespondButton s={s} />
      </div>
    )}
    <CardSessionId id={s.id} />
    {props.pin && <PinButton name={s.name} pin={props.pin} />}
    {s.status === "stale" && props.onRemove && (
      <div className="remove-bar">
      <button type="button" className="btn remove" onClick={props.onRemove} disabled={props.leaving} aria-label={`Remove ${s.name} from the fleet`}>
        Remove
      </button>
      </div>
    )}
    </div>
  );
}
