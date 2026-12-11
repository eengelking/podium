// Admin > Memories > Memory settings (#1403, SPEC 13.9, mockup/podium-admin-memories.html "settings"): the Brain switch, which is the same flag as Admin > Settings > Feature flags and asks before it changes, the weight
// amounts and the limits an Admin edits (a number saves when its box is left or on Enter, and a refusal says why under it). Nothing here holds a memory.
import { useRef, useState, type ReactNode } from "react";
import { IconWarn } from "../components/Icons";
import { AdminError, type AdminApi } from "./adminApi";
import type { BrainSettings, LimitRange as Range, WeightAmounts } from "./brainAdmin";
import { BrainConfirm } from "./BrainConfirm";
import { Panel, Section } from "./Page";
import { failText, lockOn401, useList } from "./useList";

export const SETTINGS_LEAD = "Server-wide choices for the brain. A number saves when you leave its box or press Enter.";

const WEIGHTS: { key: keyof WeightAmounts; label: string; hint: string }[] = [
  { key: "use", label: "A use", hint: "An agent opens the memory's text. Once for a person and memory in a day." },
  { key: "up", label: "An upvote", hint: "A person, or an agent for its person, votes up." },
  { key: "notRelevant", label: "Not relevant, after opening it", hint: "Zero or less. From a search summary it always counts nothing." },
  { key: "down", label: "Wrong, outdated or unsafe", hint: "Zero or less. Unsafe also flags the memory." },
  { key: "useCap", label: "Most that uses alone can add", hint: "Votes are not capped, so a much used memory can still be voted down." },
  { key: "halfLifeDays", label: "Weight half-life, in days", hint: "Weights fade by half over this long. A change first fades every weight under the old value." },
];

/** One setting an Admin edits: the key the server knows it by, how it reads and what it does. A limit's range comes from the server's answer (`ranges`). */
interface Item {
  key: string;
  label: string;
  hint: string;
}

/** The limits the server reports, in the order the page lists them (SPEC 13.9). Retention is its own section. */
const LIMITS: Item[] = [
  { key: "body", label: "Longest memory text, in characters", hint: "A save of a longer text is refused." },
  { key: "resources", label: "Resources on one memory", hint: "Files that travel with a memory." },
  { key: "resource", label: "Longest resource, in characters", hint: "Each file's own text, apart from the memory's." },
  { key: "name", label: "Longest title, in characters", hint: "What a list and a search show first." },
  { key: "description", label: "Longest description, in characters", hint: "The line an agent reads before it decides to open a memory." },
  { key: "tags", label: "Tags on one memory", hint: "More than this is refused." },
  { key: "perPerson", label: "Memories for one person", hint: "Counts their own memories, not the project's they maintain." },
  { key: "perProject", label: "Memories in one project", hint: "Counts the project's memories, shared by its members." },
  { key: "openRequestsPerPerson", label: "Open requests from one person", hint: "Asks to change a project memory that nobody has answered yet." },
  { key: "versionsPerMemory", label: "Versions kept of one memory", hint: "The oldest version goes when a new one would pass this." },
  { key: "flagsToHide", label: "Different people who flag a project memory before it is hidden", hint: "Members and agents no longer get it until a maintainer clears the flags. One person flagging twice counts once." },
];
const RETENTION: Item[] = [
  { key: "trashDays", label: "Days a deleted memory can be restored", hint: "Then its text and versions are purged, and a record without text stays." },
  { key: "tombstoneDays", label: "Days the record of a purged memory is kept", hint: "So that a sync on another machine can still delete its file." },
];

/** What a box accepts, said under its hint: a limit is a whole number in the range the server gave. */
function rangeWords(r: Range): string {
  return `From ${r.min.toLocaleString("en-US")} to ${r.max.toLocaleString("en-US")}.`;
}
/** The refusal of a limit, in the mockup's words, the same for a box that is checked here and a change the server refuses. */
function refusedWords(r: Range, saved: number): string {
  return `Enter a whole number from ${r.min.toLocaleString("en-US")} to ${r.max.toLocaleString("en-US")}. Nothing was saved. The saved value, ${saved.toLocaleString("en-US")}, still applies.`;
}

const FIXED: [string, string][] = [
  ["Stored search queries", "30 days, then deleted"],
  ["Offline copy without contact", "Expires after 3 days"],
  ["Loaded at session start", "About 25 KB of summaries"],
  ["Attached to a prompt", "At most 5 summaries"],
  ["Search before a prompt", "Gives up after 2 seconds"],
  ["Join, read and leave window", "24 hours"],
  ["Join, read and leave alert", "On the page for 30 days, with no X; its record line stays"],
  ["Requests, proposals", "90 days; their proposed text only while open"],
  ["Memory log", "As long as the memory and the record of its purge"],
];

/** One number an Admin edits, a weight amount or a limit (the server takes each under its own key). It saves when its box is left or on Enter. */
function NumberRow(props: { api: AdminApi; group: "weights" | "limits"; item: Item; value: number; range?: Range; onSaved: (more: boolean) => void; onLocked: () => void }) {
  const { item, value, range } = props;
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState("");
  // The text being saved, so that Enter and then the box being left send one change and not two.
  const saving = useRef<string | null>(null);
  const shown = text ?? String(value);
  const save = async () => {
    const t = (text ?? "").trim();
    if (text === null || t === String(value)) return setText(null);
    if (saving.current === t) return;
    // A limit is checked against its range before anything is sent: an empty, out of range or fractional text never goes to the server.
    if (range ? !/^\d+$/.test(t) || Number(t) < range.min || Number(t) > range.max : !/^-?\d+$/.test(t)) return setErr(range ? refusedWords(range, value) : `${item.label} is a whole number.`);
    saving.current = t;
    try {
      const r = await props.api<{ more: boolean }>("PUT", "/brain/settings", { [props.group]: { [item.key]: Number(t) } });
      setErr("");
      setText(null);
      props.onSaved(r.more);
    } catch (e) {
      if (!lockOn401(e, props.onLocked)) setErr(range && e instanceof AdminError && e.status === 400 ? refusedWords(range, value) : e instanceof AdminError ? e.message : failText(e));
    } finally {
      saving.current = null;
    }
  };
  const id = `set-${item.key}`;
  return (
    <div className="srow">
      <div className="setname">
        <label htmlFor={id}>
          <b>{item.label}</b>
        </label>
        <p className="hint ink2">{range ? `${item.hint} ${rangeWords(range)}` : item.hint}</p>
        {err && (
          <p className="mm-ferr" role="alert" id={`${id}-e`}>
            <IconWarn />
            {err}
          </p>
        )}
      </div>
      <input
        id={id}
        className="field mono daysbox"
        type="number"
        step={1}
        min={range?.min}
        max={range?.max}
        value={shown}
        aria-invalid={err ? true : undefined}
        aria-describedby={err ? `${id}-e` : undefined}
        onChange={(e) => (setText(e.target.value), setErr(""))}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save();
        }}
      />
    </div>
  );
}

function Rows({ rows }: { rows: ReactNode }) {
  return <dl className="kv mm-pad">{rows}</dl>;
}

export function MemorySettingsTab({ api, onLocked }: { api: AdminApi; onLocked: () => void }) {
  const list = useList<BrainSettings>(api, "/brain/settings", onLocked);
  const [asking, setAsking] = useState(false);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  const d = list.data;
  const flip = async () => {
    try {
      await api("PUT", "/settings", { features: { brain: !d?.on } });
      setErr("");
      setAsking(false);
      list.reload();
    } catch (e) {
      if (!lockOn401(e, onLocked)) setErr(failText(e));
    }
  };
  // Each save, a weight or a limit, is said to a screen reader once it is stored (the mockup's say("Saved.")).
  const [saved, setSaved] = useState(0);
  const limitRow = (l: Item) => <NumberRow key={l.key} api={api} group="limits" item={l} value={d!.limits[l.key]!} range={d!.ranges?.[l.key]} onSaved={() => (setSaved((n) => n + 1), list.reload())} onLocked={onLocked} />;
  if (!d) return list.error ? <div className="err" role="alert">Could not load the memory settings ({list.error}).</div> : <div className="empty">Loading…</div>;
  return (
    <>
      <span className="vh" role="status" aria-live="polite" key={saved} data-testid="saved-say">
        {saved > 0 ? "Saved." : ""}
      </span>
      <Section id="h-brain" title="Brain" help="The same switch as Admin > Settings > Feature flags.">
        <Panel>
          <div className="srow">
            <div className="setname">
              <b id="brain-n">Brain</b>
              <span className="fid">brain</span>
              <p className="hint ink2">Agents can keep and find memories. Nothing happens until a person turns a mode on in My reporters.</p>
            </div>
            <div className="sw">
              <button type="button" role="switch" aria-checked={d.on} aria-labelledby="brain-n brain-s" data-testid="brain-switch" onClick={() => setAsking(true)} />
              <span id="brain-s">{d.on ? "On" : "Off"}</span>
            </div>
          </div>
          {err && (
            <div className="err" role="alert">
              {err}
            </div>
          )}
        </Panel>
      </Section>
      {asking && <BrainConfirm on={d.on} onYes={() => void flip()} onClose={() => setAsking(false)} />}
      <Section id="h-weight" title="Weight" help="A higher weight comes first in searches. A new amount counts from now on; stored weights are not worked out again.">
        <Panel>
          {d.weights ? (
            WEIGHTS.map((w) => <NumberRow key={w.key} api={api} group="weights" item={w} value={d.weights![w.key]} onSaved={(m) => (setMore(m), setSaved((n) => n + 1), list.reload())} onLocked={onLocked} />)
          ) : (
            <div className="none">
              <b>The weights are not available</b>
              <p className="hint">This server keeps no weight settings.</p>
            </div>
          )}
          {more && (
            <p className="hint mm-pad" role="status">
              The stored weights are still being faded to the new half-life. It goes on in the background.
            </p>
          )}
        </Panel>
      </Section>
      <Section id="h-lim" title="Limits" help="Lowering a limit never cuts what exists. A new write over the limit is refused and told which one.">
        <Panel>{LIMITS.filter((l) => d.limits[l.key] !== undefined).map(limitRow)}</Panel>
      </Section>
      <Section id="h-ret" title="Retention">
        <Panel>{RETENTION.filter((l) => d.limits[l.key] !== undefined).map(limitRow)}</Panel>
      </Section>
      <Section id="h-fix" title="Fixed" help="These are not settings.">
        <Panel>
          <Rows
            rows={FIXED.map(([k, v]) => (
              <div className="kvrow" key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          />
        </Panel>
      </Section>
    </>
  );
}
