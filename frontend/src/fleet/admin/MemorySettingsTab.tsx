// Admin > Memories > Memory settings (#1403, SPEC 13.9, mockup/podium-admin-memories.html "settings"): the Brain switch, which is the same flag as Admin > Settings > Feature flags and asks before it changes, the weight
// amounts an Admin edits (a number saves when its box is left or on Enter, and a refusal says why under it), and the limits in force, which are shown and not yet editable. Nothing here holds a memory.
import { useState, type ReactNode } from "react";
import { IconWarn } from "../components/Icons";
import { AdminError, type AdminApi } from "./adminApi";
import type { BrainSettings, WeightAmounts } from "./brainAdmin";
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

/** The limits the server reports, in the order the page lists them, and how each reads. Retention is its own section. */
const LIMITS: [string, string][] = [
  ["body", "Longest memory text, in characters"],
  ["resources", "Resources on one memory"],
  ["resource", "Longest resource, in characters"],
  ["name", "Longest title, in characters"],
  ["description", "Longest description, in characters"],
  ["tags", "Tags on one memory"],
  ["perPerson", "Memories for one person"],
  ["perProject", "Memories in one project"],
  ["openRequestsPerPerson", "Open requests from one person"],
  ["versionsPerMemory", "Versions kept of one memory"],
];
const RETENTION: [string, string, string][] = [
  ["trashDays", "Days a deleted memory can be restored", "Then its text and versions are purged, and a record without text stays."],
  ["tombstoneDays", "Days the record of a purged memory is kept", "So that a sync on another machine can still delete its file."],
];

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

function WeightRow(props: { api: AdminApi; item: (typeof WEIGHTS)[number]; value: number; onSaved: (key: keyof WeightAmounts, more: boolean) => void; onLocked: () => void }) {
  const { item, value } = props;
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const shown = text ?? String(value);
  const save = async () => {
    const t = (text ?? "").trim();
    if (text === null || t === String(value)) return setText(null);
    if (!/^-?\d+$/.test(t)) return setErr(`${item.label} is a whole number.`);
    try {
      const r = await props.api<{ more: boolean }>("PUT", "/brain/settings", { weights: { [item.key]: Number(t) } });
      setErr("");
      setText(null);
      props.onSaved(item.key, r.more);
    } catch (e) {
      if (!lockOn401(e, props.onLocked)) setErr(e instanceof AdminError ? e.message : failText(e));
    }
  };
  const id = `set-${item.key}`;
  return (
    <div className="srow">
      <div className="setname">
        <label htmlFor={id}>
          <b>{item.label}</b>
        </label>
        <p className="hint ink2">{item.hint}</p>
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
  if (!d) return list.error ? <div className="err" role="alert">Could not load the memory settings ({list.error}).</div> : <div className="empty">Loading…</div>;
  return (
    <>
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
            WEIGHTS.map((w) => <WeightRow key={w.key} api={api} item={w} value={d.weights![w.key]} onSaved={(_k, m) => (setMore(m), list.reload())} onLocked={onLocked} />)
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
      <Section id="h-lim" title="Limits" help="Lowering a limit never cuts what exists. A new write over the limit is refused and told which one. These are the limits in force: changing them is not available yet.">
        <Panel>
          <Rows
            rows={LIMITS.filter(([k]) => d.limits[k] !== undefined).map(([k, label]) => (
              <div className="kvrow" key={k}>
                <dt>{label}</dt>
                <dd className="mono" data-testid={`limit-${k}`}>
                  {d.limits[k]!.toLocaleString("en-US")}
                </dd>
              </div>
            ))}
          />
        </Panel>
      </Section>
      <Section id="h-ret" title="Retention">
        <Panel>
          <Rows
            rows={RETENTION.filter(([k]) => d.limits[k] !== undefined).map(([k, label, hint]) => (
              <div className="kvrow" key={k}>
                <dt>
                  {label}
                  <span className="hint"> {hint}</span>
                </dt>
                <dd className="mono" data-testid={`limit-${k}`}>
                  {d.limits[k]!.toLocaleString("en-US")}
                </dd>
              </div>
            ))}
          />
        </Panel>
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
