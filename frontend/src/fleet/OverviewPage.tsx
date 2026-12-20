// The Overview of My memories (#1673, SPEC 13.8, mockup/podium-align-my-memories.html section 7): a dashboard. What waits on the person, what changed since they last looked and how often their memories were used each day, and which memories
// might be stale or wrong. Every number comes from `GET /brain/overview` in one answer, so the page asks nothing else; it asks again, with the rest of My memories, when the stream's content-free `brain` counter moves. Text of a memory is drawn as text.
import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader, Panel, Section } from "./admin/Page";
import { Modal } from "./components/Modal";
import { raiseNotice, dropNotice } from "./components/noticeStore";
import { areaPoints, seriesPoints } from "./chart";
import { dayOf, hashOf, plural, refusalOf, useLive, type ListPreset, type MemoriesView } from "./memoriesView";
import { dayWord } from "./memoryListModel";
import { changedLine, chartDay, chartOf, needTiles, stampOf, usesWord, type Needs } from "./overviewModel";
import { diffLines, TextDiff } from "./requestParts";
import type { MemoriesApi, MemoryOverview, OverviewChangedRow, OverviewHealthRow } from "./respondApi";

const NOTICE_LIFE_MS = 8000;

interface Props {
  /** The plain overview the menu reads: the counts, `needs` and `lastVisit`. The dashboard is asked for here, and only here. */
  overview: MemoryOverview;
  needs: Needs;
  api: Pick<MemoriesApi, "get" | "version" | "overview">;
  /** The stream's content-free `brain` counter: the dashboard is read again when it moves. */
  rev: number;
  /** Whether every one of the person's machines has the brain off: the page is then an introduction. Null while it is not known, and the dashboard shows until it is. */
  off: boolean | null;
}

/** The list a number opens: the project it is in, or Global. */
const listView = (projectId: number | null, preset: ListPreset): MemoriesView => (projectId === null ? { view: "global", preset } : { view: "project", id: projectId, preset });

/** Where Requests opens until the page across projects exists (#1680): the first project the person maintains, else the first they are in. */
export function requestsTarget(overview: Pick<MemoryOverview, "projects">): MemoriesView {
  const p = overview.projects.find((x) => x.maintainer) ?? overview.projects[0];
  return p ? { view: "requests", id: p.id } : { view: "overview" };
}

export function Overview({ overview, needs, api, off, rev }: Props) {
  // The dashboard is a read of its own, made only while this page is open, and it is the call that notes the visit.
  const [dash, setDash] = useState<MemoryOverview | null>(null);
  const [err, setErr] = useState("");
  const loadDash = useCallback(async () => {
    try {
      setDash(await api.overview(true));
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api]);
  useLive(rev, loadDash, "dashboard");
  const lastVisit = (dash ?? overview).lastVisit ?? null;
  const since = dash?.since ?? { changed: 0, uses: 0, votes: { up: 0, down: 0 }, rows: [] };
  const usage = dash?.usage ?? [];
  const health = dash?.health;
  const [version, setVersion] = useState<OverviewChangedRow | null>(null);
  const total = overview.projects.reduce((a, p) => a + p.personal + p.shared, overview.global);
  // The introduction is for a person with nothing: the brain is off on every machine, nothing waits on them and they hold no memory. Work that waits is never hidden behind it.
  const intro = off === true && needs.total === 0 && total === 0 && overview.trash === 0;
  const lead = intro
    ? "What your agents remember, across all your projects, once the brain is on."
    : lastVisit === null
      ? "What your agents remember across all your projects, and what waits on you."
      : `What your agents remember across all your projects, what waits on you, and what changed since you last looked on ${stampOf(lastVisit)}.`;
  if (intro)
    return (
      <>
        <PageHeader title="My memories" lead={lead} />
        <Panel>
          <div className="mm-pad mm-intro" data-testid="overview-off">
            <h2>The brain is off on all your machines</h2>
            <p>When you turn it on for a machine, your agents there can save what they learn as memories and find them again in later sessions, on any of your machines.</p>
            <ul>
              <li>Nothing you or your agents save is shared with anyone until you share it.</li>
              <li>You choose per machine: agents can only read memories, or read and write them.</li>
              <li>Syncing with a machine&apos;s local memory folder is a separate switch, and its first sync shows you what it would do before it does anything.</li>
            </ul>
            <div className="row2">
              <a className="btn pri" href={hashOf({ view: "settingsMemories" })}>
                Open Memories
              </a>
            </div>
          </div>
        </Panel>
      </>
    );

  const tiles = needTiles(requestsTarget(overview));
  const waiting = tiles.some((t) => needs[t.key] > 0);
  const first = since.rows[0];
  const listAll = first ? listView(first.projectId, { quick: "since" }) : listView(overview.projects[0]?.id ?? null, { quick: "since" });
  return (
    <>
      <PageHeader title="My memories" lead={lead} />
      <Section id="ov-needs-h" title="Needs you" help={waiting ? "Each waits for your decision. Nothing changes until you make it." : "Nothing waits on you right now."}>
        <div className="kpis mm-kpis" data-testid="overview-needs">
          {tiles.map((t) => (
            <a key={t.key} className={needs[t.key] > 0 ? "kpi mm-kpib mm-need" : "kpi mm-kpib"} href={hashOf(t.view)} data-testid={`need-${t.key}`}>
              <span className="k">{t.label}</span>
              <span className="v mono">{needs[t.key] > 0 ? needs[t.key] : "None"}</span>
              <span className="mm-ks kpi-cap">{needs[t.key] > 0 ? t.sub : "Nothing waiting."}</span>
            </a>
          ))}
        </div>
      </Section>
      {err && !dash && (
        <div className="errbox" role="alert">
          Could not load the rest of the page: {err}
        </div>
      )}
      <Section id="ov-since-h" title={lastVisit === null ? "Since your last visit" : `Since your last visit, ${dayWord(lastVisit)}`}>
        <div className="kpis mm-kpis" data-testid="overview-since">
          <div className="kpi">
            <span className="k">Memories your agents changed</span>
            <span className="v mono">{since.changed}</span>
            <span className="mm-ks kpi-cap">In every project. The list is below.</span>
          </div>
          <div className="kpi">
            <span className="k">Times your memories were used</span>
            <span className="v mono">{since.uses}</span>
            <svg className="sp" viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
              <polygon className="area" points={areaPoints(usage.map((u) => u.use), 100, 26)} />
              <polyline points={seriesPoints(usage.map((u) => u.use), 100, 26)} />
            </svg>
            <span className="mm-ks kpi-cap">Agents opened them from a search.</span>
          </div>
          <div className="kpi">
            <span className="k">Votes on your memories</span>
            <span className="v mono">{`+${since.votes.up}, −${since.votes.down}`}</span>
            <span className="mm-ks kpi-cap">Up and down, by you and members.</span>
          </div>
        </div>
        <div className="mm-wall">
          <div className="card mm-card2" id="since-list" data-testid="what-changed">
            <div className="mm-cardh">
              <h3>What changed</h3>
              <a className="btn sm" href={hashOf(listAll)} data-testid="list-them-all">
                List them all
              </a>
            </div>
            {since.rows.length > 0 ? (
              <ul className="mm-rows">
                {since.rows.map((r) => (
                  <li key={r.id}>
                    <div>
                      <a className="mm-open mono" href={hashOf({ view: "memory", id: r.id })}>
                        {r.name}
                      </a>
                      <span className="sub">{changedLine(projectName(overview, r.projectId), r.by, r.byKind, r.byYou, r.changedAt)}</span>
                    </div>
                    <button type="button" className="btn sm" aria-label={`What changed in ${r.name}`} aria-haspopup="dialog" onClick={() => setVersion(r)}>
                      What changed
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint mm-pad">Nothing changed since your last visit.</p>
            )}
          </div>
          <div className="card mm-card2 mm-chartcard" id="ov-chart">
            <UsageChart usage={usage} lastVisit={lastVisit} firstList={listView(overview.projects[0]?.id ?? null, { sort: "used" })} />
          </div>
        </div>
      </Section>
      <Section id="ov-health-h" title="Might be stale or wrong" help="Memories nobody has confirmed lately, that were voted down, that no search has used, or that were flagged. Choose a number to see those memories.">
        <div className="kpis mm-kpis" data-testid="overview-health">
          <div className="kpi">
            <span className="k">Not checked in 90 days</span>
            <span className="v mono">{health?.total.stale ?? 0}</span>
            <span className="mm-ks kpi-cap">Of {plural(health?.total.memories ?? total, "memory", "memories")}.</span>
          </div>
          <div className="kpi">
            <span className="k">Voted down</span>
            <span className="v mono">{health?.total.down ?? 0}</span>
            <span className="mm-ks kpi-cap">At least one down vote.</span>
          </div>
          <div className="kpi">
            <span className="k">Never used</span>
            <span className="v mono">{health?.total.never ?? 0}</span>
            <span className="mm-ks kpi-cap">No search has opened them.</span>
          </div>
          <div className="kpi">
            <span className="k">Flagged</span>
            <span className="v mono">{health?.total.flagged ?? 0}</span>
            <span className="mm-ks kpi-cap">Reported as unsafe or wrong.</span>
          </div>
        </div>
        {health?.truncated && <p className="hint">The figures are of the newest 1000 memories of each list.</p>}
        <div className="mm-wall mm-wall-p">
          {health ? [...health.projects, health.global].map((r) => <HealthCard key={r.id ?? "global"} row={r} most={Math.max(1, ...[...health.projects, health.global].map((x) => x.memories))} />) : null}
        </div>
      </Section>
      {version && <VersionDialog api={api} row={version} project={projectName(overview, version.projectId)} onClose={() => setVersion(null)} />}
    </>
  );
}

const projectName = (o: Pick<MemoryOverview, "projects">, id: number | null): string => (id === null ? "Global" : (o.projects.find((p) => p.id === id)?.name ?? "A project"));

function HealthCard({ row, most }: { row: OverviewHealthRow; most: number }) {
  const stat = (n: number, preset: ListPreset, label: string) => (
    <div className="mm-pst">
      <span className="k">{label}</span>
      {n > 0 ? (
        <a className="mm-numbtn" href={hashOf(listView(row.id, preset))} aria-label={`${n} in ${row.name}: ${label.toLowerCase()}`}>
          {n}
        </a>
      ) : (
        <span className="mm-zero">0</span>
      )}
    </div>
  );
  return (
    <div className="card mm-pcard" data-testid="health-card">
      <div className="mm-cardh">
        <h3>
          <a className="mm-open" href={hashOf(listView(row.id, {}))}>
            {row.name}
          </a>
        </h3>
        <span className="mm-hbar">
          <i style={{ ["--w" as string]: `${(row.memories / most) * 100}%` }} aria-hidden="true" />
          <span>{plural(row.memories, "memory", "memories")}</span>
        </span>
      </div>
      <div className="mm-pstats">
        {stat(row.stale, { quick: "stale" }, "Not checked in 90 days")}
        {stat(row.down, { quick: "down" }, "Voted down")}
        {stat(row.never, { quick: "never" }, "Never used")}
        {stat(row.flagged, { flagged: true }, "Flagged")}
      </div>
      {row.stale + row.down + row.never + row.flagged === 0 && <p className="hint mm-allok">Nothing here needs a look.</p>}
    </div>
  );
}

/** The bars of the last 30 days, each a button that opens the list sorted by last use (#1673, /dataviz: two tones that differ in lightness, a legend, a marker and the numbers as a table). */
function UsageChart({ usage, lastVisit, firstList }: { usage: NonNullable<MemoryOverview["usage"]>; lastVisit: number | null; firstList: MemoriesView }) {
  const m = useMemo(() => chartOf(usage, lastVisit), [usage, lastVisit]);
  const open = () => {
    const id = "memory-sorted";
    raiseNotice({ id, severity: "info", name: "Sorted by last used", reply: true, autoHideMs: NOTICE_LIFE_MS, onClose: () => dropNotice(id), body: <><b>Sorted by last used</b> The memories your agents used most recently come first.</> }, 30_000);
    window.location.hash = hashOf(firstList);
  };
  const n = usage.length;
  return (
    <figure className="mm-chart" aria-labelledby="ch-t" data-testid="usage-chart">
      <figcaption id="ch-t" className="mm-cht">
        Times agents used your memories, per day, last 30 days
      </figcaption>
      <div className="mm-plot">
        <div className="mm-yl" aria-hidden="true">
          <span style={{ ["--y" as string]: "100%" }}>{m.top}</span>
          <span style={{ ["--y" as string]: "50%" }}>{m.top / 2}</span>
          <span style={{ ["--y" as string]: "0%" }}>0</span>
        </div>
        <div className="mm-area">
          <div className="mm-grid" aria-hidden="true">
            <i style={{ ["--y" as string]: "100%" }} />
            <i style={{ ["--y" as string]: "50%" }} />
            <i className="mm-base" style={{ ["--y" as string]: "0%" }} />
          </div>
          <div className="mm-cols" role="group" aria-label="Uses per day. Choose a day to list your memories by last use.">
            {m.bars.map((b) => (
              // A bar is 8 to 16 px wide, under WCAG 2.5.8's 24 px, so it is a pointer shortcut only: not focusable and hidden from assistive technology. Each row of "Show the numbers" has the real button.
              <span key={b.day} className="mm-colw">
                <span className={b.fresh ? "mm-col mm-col-new" : "mm-col"} aria-hidden="true" title={`${usesWord(b.use)}. ${chartDay(b.day)}${b.fresh ? ". Since your last visit" : ""}`} onClick={open}>
                  <span style={{ ["--h" as string]: `${b.height.toFixed(1)}%` }} />
                </span>
              </span>
            ))}
          </div>
          {m.mark !== null && (
            <div className="mm-mark" style={{ ["--x" as string]: `${m.mark.toFixed(2)}%` }} aria-hidden="true">
              <span>Your last visit</span>
            </div>
          )}
        </div>
      </div>
      {n > 0 && (
        <div className="mm-xl" aria-hidden="true">
          <span>{chartDay(usage[0]!.day)}</span>
          <span>{chartDay(usage[Math.floor((n - 1) / 2)]!.day)}</span>
          <span>{chartDay(usage[n - 1]!.day)}</span>
        </div>
      )}
      <p className="hint mm-key2">
        {lastVisit !== null && (
          <>
            <span className="mm-sw mm-sw-new" />
            Since your last visit{" "}
          </>
        )}
        <span className="mm-sw" />
        {lastVisit !== null ? "Before it" : "Per day"}
      </p>
      <details className="mm-tview">
        <summary>Show the numbers</summary>
        <table className="ptab">
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col" className="mm-num">
                Uses
              </th>
            </tr>
          </thead>
          <tbody>
            {usage.map((u) => (
              <tr key={u.day}>
                <td>
                  <button type="button" className="btn sm" data-testid="chart-day" aria-label={`${chartDay(u.day)}, ${usesWord(u.use)}: list memories by last use`} onClick={open}>
                    {chartDay(u.day)}
                  </button>
                </td>
                <td className="mm-num">{u.use}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

interface VersionMeta {
  id: string;
  label: string;
  current: boolean;
}

/** "What changed": the version dialog in Changes mode. It reads the list of versions and the text of two only, the current one and the one before it; another version's text is read when the person picks it in "Compared with". The text is drawn as text. */
function VersionDialog({ api, row, project, onClose }: { api: Props["api"]; row: OverviewChangedRow; project: string; onClose: () => void }) {
  const [metas, setMetas] = useState<VersionMeta[] | null>(null);
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"text" | "diff">("diff");
  const [shownId, setShownId] = useState<string | null>(null);
  const [againstId, setAgainstId] = useState<string | null>(null);
  const need = useCallback(
    async (ids: string[]) => {
      try {
        const got = await Promise.all(ids.map(async (id) => [id, (await api.version(row.id, id)).version.body] as const));
        setBodies((b) => ({ ...b, ...Object.fromEntries(got) }));
      } catch (e) {
        setErr(refusalOf(e));
      }
    },
    [api, row.id],
  );
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const d = await api.get(row.id);
        if (!live) return;
        const sorted = [...d.versions].sort((a, b) => b.t - a.t).map((v) => ({ id: v.id, label: `${dayOf(v.t)} by ${v.authorName}`, current: v.current }));
        const cur = Math.max(0, sorted.findIndex((v) => v.current));
        const prev = sorted[cur + 1];
        setMetas(sorted);
        setShownId((prev ?? sorted[cur])?.id ?? null);
        setAgainstId(sorted[cur]?.id ?? null);
        if (!prev) setMode("text");
        await need([...new Set([sorted[cur]?.id, prev?.id].filter((x): x is string => x !== undefined))]);
      } catch (e) {
        if (live) setErr(refusalOf(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [api, row.id, need]);
  const shown = metas?.find((v) => v.id === shownId);
  const against = metas?.find((v) => v.id === againstId);
  const others = metas ? metas.filter((v) => v.id !== shownId) : [];
  const pick = (id: string) => {
    setAgainstId(id);
    if (bodies[id] === undefined) void need([id]);
  };
  const ready = shown && against && bodies[shown.id] !== undefined && (mode === "text" || bodies[against.id] !== undefined);
  return (
    <Modal titleId="ov-ver-title" title={shown ? shown.label : row.name} sub={`${row.name}. ${project}`} className="sm mm-wide" wrapClass="adminv" onClose={onClose}>
      <div className="sbody" data-testid="overview-version">
        {err ? (
          <div className="errbox" role="alert">
            {err}
          </div>
        ) : !metas || !shown || !against ? (
          <p className="hint">Loading…</p>
        ) : (
          <>
            <div className="row2 mm-gap0">
              <span className="seg" role="group" aria-label="Show">
                <button type="button" aria-pressed={mode === "text"} onClick={() => setMode("text")}>
                  Text
                </button>
                <button type="button" aria-pressed={mode === "diff"} disabled={others.length === 0} onClick={() => setMode("diff")}>
                  Changes
                </button>
              </span>
              {mode === "diff" && (
                <div className="mm-inline">
                  <label className="mm-flabel" htmlFor="ov-ver-against">
                    Compared with
                  </label>
                  <select id="ov-ver-against" className="field" value={against.id} onChange={(e) => pick(e.target.value)}>
                    {others.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            {!ready ? (
              <p className="hint">Loading…</p>
            ) : mode === "diff" ? (
              <>
                <p className="hint">Red is in this version and not in {against.label}. Green is the other way round.</p>
                <TextDiff lines={diffLines(bodies[shown.id]!.split("\n"), bodies[against.id]!.split("\n"))} label={`Changes from this version to ${against.label}`} />
              </>
            ) : (
              <pre className="mm-text" data-testid="version-text">
                {bodies[shown.id]}
              </pre>
            )}
            {ready && (
              <p className="hint mm-gap">
                {bodies[shown.id]!.length} characters.{shown.current ? " This is what agents get now." : ""}
              </p>
            )}
          </>
        )}
      </div>
      <div className="sfoot row2">
        <button type="button" className="btn pri" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
