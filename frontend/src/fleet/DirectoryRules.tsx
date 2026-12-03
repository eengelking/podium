// My reporters > Directories with no git remote (#1396, mockup/podium-my-reporters-brain.html, SPEC 13.3 and 13.8): a project is found by the repository's name, so a folder with no `origin` has
// none until its person names one. The folder is picked from those the reporter's sessions started in, never typed as a path. It is the person's own data; no Admin sees it.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Pager } from "./admin/Pager";
import { Panel, Section } from "./admin/Page";
import { ConfirmDialog } from "./admin/ProjectDialogs";
import { NAME_PATTERN, NAME_WORDS, failWords } from "./admin/projectsApi";
import { SortTh } from "./admin/SortTh";
import type { Sorting } from "./admin/adminApi";
import type { BrainApi, DirectoryRules as Read } from "./respondApi";

export function DirectoryRules({ api, reporters }: { api: BrainApi; reporters: { key: string; machine: string }[] }) {
  const [key, setKey] = useState(reporters[0]?.key ?? "");
  const [by, setBy] = useState<Sorting>({ sort: "directory", dir: "asc" });
  const [paging, setPaging] = useState({ page: 1, pageSize: 25 });
  const [data, setData] = useState<Read | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [dir, setDir] = useState("");
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [said, setSaid] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeErr, setRemoveErr] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // The reporter that was picked may go away from the list; the first one stands in.
  const current = reporters.some((r) => r.key === key) ? key : (reporters[0]?.key ?? "");

  useEffect(() => {
    if (!current) return;
    let live = true;
    api.rules(current, { sort: by.sort, dir: by.dir, page: paging.page, pageSize: paging.pageSize }).then(
      (d) => {
        if (!live) return;
        setData(d);
        setLoadErr("");
      },
      (e: unknown) => live && setLoadErr(e instanceof Error && e.message ? e.message : "the server did not answer"),
    );
    return () => {
      live = false;
    };
  }, [api, current, by, paging, tick]);

  // The names of the projects the person is a member of, offered as they type; a failure leaves the box as a plain one.
  useEffect(() => {
    let live = true;
    api.projects().then(
      (r) => live && setKnown(r.projects.map((p) => p.name)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, tick]);

  if (!reporters.length) return null;
  const offered = data?.unruled.rows ?? [];
  const chosen = offered.includes(dir) ? dir : (offered[0] ?? "");
  const machine = reporters.find((r) => r.key === current)?.machine ?? "";

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!NAME_PATTERN.test(n)) return setErr(NAME_WORDS);
    try {
      await api.setRule(current, chosen, n);
      setErr("");
      setName("");
      setSaid(`${chosen} is in the project ${n}. A session already running keeps the project it started in.`);
      setPaging((p) => ({ ...p, page: 1 }));
      reload();
    } catch (e2) {
      setErr(failWords(e2, "save that project"));
    }
  };
  const remove = async (directory: string) => {
    try {
      await api.removeRule(current, directory);
      setRemoving(null);
      setRemoveErr("");
      setSaid(`${directory} has no project now.`);
      reload();
    } catch (e) {
      // The question stays open with the reason in it, where the person is looking.
      setRemoveErr(failWords(e, "remove that project"));
    }
  };

  return (
    <Section id="pm-dirs-h" title="Directories with no git remote" help="Podium finds a project by its repository's name, so a folder with no git remote has none until you name one. A session already running keeps the project it started in.">
      <Panel>
        {reporters.length > 1 && (
          <div className="tool">
            <div className="f">
              <label htmlFor="pm-dirs-reporter">Reporter</label>
              <select id="pm-dirs-reporter" className="field sm" value={current} onChange={(e) => (setKey(e.target.value), setData(null), setLoadErr(""), setPaging((p) => ({ ...p, page: 1 })))}>
                {reporters.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.machine}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        {loadErr && (
          <div className="err" role="alert">
            Could not load the directories of {machine} ({loadErr}). It tries again when you change something.
          </div>
        )}
        <div className="pm-note">
          <p className="hint" id="pm-dirs-intro">
            A directory with no git remote has no project, so agents working there get only your Global memories. Name its project here to give them that project's memories too.
          </p>
        </div>
        {data && data.rules.total === 0 && (
          <div className="none" data-testid="dirs-empty">
            <b>No directory has been given a project</b>
            <p className="hint">A directory with a git remote needs nothing here: its project is the repository's name.</p>
          </div>
        )}
        {data && data.rules.total > 0 && (
          <div className="tw2 scroll" tabIndex={0} role="region" aria-label="Directories you have given a project" /* NOSONAR S6845: a focusable scroll region, by design */>
            <table className="ptab sg-fixed" aria-label="Directories you have given a project" data-testid="dirs-table">
              <colgroup>
                <col />
                <col />
                <col className="sg-c-acts" />
              </colgroup>
              <thead>
                <tr>
                  <SortTh label="Directory" k="directory" by={by} onSort={(s) => (setBy(s), setPaging((p) => ({ ...p, page: 1 })))} />
                  <SortTh label="Its project" k="project" by={by} onSort={(s) => (setBy(s), setPaging((p) => ({ ...p, page: 1 })))} />
                  <th scope="col">
                    <span className="vh">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.rules.rows.map((r) => (
                  <tr key={r.directory}>
                    <td className="mono" title={r.directory}>
                      {r.directory}
                    </td>
                    <td title={r.project}>{r.project}</td>
                    <td>
                      <div className="acts">
                        <button type="button" className="btn sm dng" aria-haspopup="dialog" aria-label={`Remove the project of ${r.directory}`} onClick={() => (setRemoveErr(""), setRemoving(r.directory))}>
                          Remove…
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.rules.total > 0 && <Pager id="pm-dirs" page={data.rules.page} pageSize={data.rules.pageSize} total={data.rules.total} onPage={(n) => setPaging({ ...paging, page: n })} onSize={(n) => setPaging({ page: 1, pageSize: n })} />}
        {data && offered.length > 0 && (
          <form className="ruleform" onSubmit={(e) => void add(e)} autoComplete="off">
            <label htmlFor="pm-dir">Directory</label>
            <select id="pm-dir" className="field sm" value={chosen} onChange={(e) => setDir(e.target.value)}>
              {offered.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <label htmlFor="pm-dir-project">Its project</label>
            <input id="pm-dir-project" className="field" maxLength={61} list="pm-dir-projects" value={name} aria-describedby={err ? "pm-dir-e" : "pm-dir-h"} aria-invalid={err ? true : undefined} onChange={(e) => setName(e.target.value)} />
            <datalist id="pm-dir-projects">
              {known.map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
            <button type="submit" className="btn" data-testid="dirs-add">
              Name project
            </button>
          </form>
        )}
        {data && offered.length === 0 && data.rules.total === 0 && (
          <p className="hint">{`A directory shows here once a session on ${machine} starts in a folder with no git remote.`}</p>
        )}
        <div className="pm-note">
          {err ? (
            <div className="err" role="alert" id="pm-dir-e">
              {err}
            </div>
          ) : (
            <p className="hint" id="pm-dir-h">
              Letters, digits and hyphens, at most 60. A session already running keeps the project it started in.
            </p>
          )}
          <p className="vh" role="status">
            {said}
          </p>
        </div>
      </Panel>
      {removing !== null && (
        <ConfirmDialog
          id="removeRuleTitle"
          title={<>Remove the project of {removing}?</>}
          words="New sessions there no longer work in that project. Memories are not deleted."
          yes="Remove"
          danger
          err={removeErr}
          onYes={() => void remove(removing)}
          onClose={() => {
            setRemoving(null);
            setRemoveErr("");
          }}
        />
      )}
    </Section>
  );
}
