// Settings > Tags of My memories (#1689, SPEC 13.8, mockup/podium-align-my-memories.html section 30): every tag of the memories the person reads, with how many are theirs to change. Renaming or deleting one changes each of
// those, a new version each. The server decides which they are; the page only says how many, and asks before a merge or a delete.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import "./chat.css";
import { PageHeader, Panel } from "./admin/Page";
import { Pager } from "./admin/Pager";
import { Blank } from "./components/Blank";
import { IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { askSearchFocus, hashOf, raiseSaid, refusalOf, useLive } from "./memoriesView";
import type { MemoriesApi, MemoryTag } from "./respondApi";

const LEAD = "Tags are how search finds a memory. A tag exists while a memory has it. Renaming or deleting one here changes every memory of yours that has it, and each change is a new version.";
const TAG = /^[a-z0-9-]{1,40}$/;
/** The most characters a tag has. */
const TAG_MAX = 40;

type Ask = { kind: "merge"; tag: string; to: string; yours: number } | { kind: "delete"; tag: string; yours: number };
type Renaming = { tag: string; to: string; err: string };

/** What is wrong with a new name, in the board's words; empty when it is one. */
export const tagError = (to: string): string => (TAG.test(to) ? "" : to.length > TAG_MAX ? `That has ${to.length} characters. A tag is at most ${TAG_MAX}.` : "A tag uses only a to z, 0 to 9 and -, 1 to 40 of them.");

export function SettingsTagsPage({ api, rev, projects }: { api: MemoriesApi; rev: number; projects: ReadonlyArray<{ id: number }> }) {
  const [tags, setTags] = useState<MemoryTag[] | null>(null);
  const [err, setErr] = useState("");
  /** What the last change could not do. The read of the tags has its own error, which a good read clears. */
  const [said, setSaid] = useState("");
  const [find, setFind] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  /** The control that takes the focus on the next draw. */
  const focus = useRef("");
  const load = useCallback(async () => {
    try {
      setTags((await api.tags()).tags);
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api]);
  const reload = useLive(rev, load, "tags");
  useEffect(() => {
    if (!focus.current) return;
    const el = document.getElementById(focus.current);
    if (!el) return;
    focus.current = "";
    el.focus();
    if (el instanceof HTMLInputElement) el.select();
  });

  const head = <PageHeader title="Tags" lead={LEAD} />;
  if (!tags)
    return (
      <>
        {head}
        <Panel>{err ? <div className="errbox" role="alert">{err}</div> : <p className="hint mm-pad">Loading…</p>}</Panel>
      </>
    );
  if (tags.length === 0)
    return (
      <>
        {head}
        <Blank title="No tags yet">Add a tag to a memory, on its page or in its row, and it shows here.</Blank>
      </>
    );

  const f = find.toLowerCase();
  const rows = tags.filter((t) => t.tag.includes(f));
  const at = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const shown = rows.slice((at - 1) * pageSize, at * pageSize);

  /** Where a tag's chip goes: the list of the first project of the person's that holds it, or Global, searching for the tag. */
  const listOf = (t: MemoryTag): string => {
    const project = t.projects.find((p) => p.id !== null && projects.some((x) => x.id === p.id));
    return hashOf(project ? { view: "project", id: project.id!, preset: { tag: t.tag } } : { view: "global", preset: { tag: t.tag } });
  };

  const change = async (run: () => Promise<{ changed: number; failed: number }>, tag: string, title: string, text: (n: number) => string) => {
    setBusy(true);
    setSaid("");
    try {
      const out = await run();
      if (out.changed > 0) raiseSaid({ id: "memory-tag", title, text: text(out.changed) });
      if (out.failed > 0) setSaid(`${out.failed} of your memories could not be changed and still ${out.failed === 1 ? "has" : "have"} ${tag}. Try again.`);
      focus.current = "tg-q";
      setRenaming(null);
    } catch (e) {
      setSaid(refusalOf(e));
    }
    setAsk(null);
    setBusy(false);
    await reload();
  };
  const rename = (tag: string, to: string, merge: boolean) =>
    change(() => api.renameTag(tag, to), tag, merge ? "Tags merged" : "Tag renamed", (n) => `${tag} is now ${to} on ${n} of your memories.`);

  const save = (yours: number) => {
    if (!renaming || busy) return;
    const to = renaming.to.trim().replace(/^#/, "").toLowerCase();
    const wrong = tagError(to);
    if (wrong) {
      focus.current = "ren-in";
      return setRenaming({ ...renaming, err: wrong });
    }
    if (to === renaming.tag) return cancel();
    if (tags.some((t) => t.tag === to)) return setAsk({ kind: "merge", tag: renaming.tag, to, yours });
    void rename(renaming.tag, to, false);
  };
  const cancel = () => {
    if (!renaming) return;
    focus.current = `tag-ren-${renaming.tag}`;
    setRenaming(null);
  };
  const keys = (e: KeyboardEvent, yours: number) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save(yours);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  };
  const closeAsk = () => {
    if (!ask) return;
    focus.current = ask.kind === "merge" ? "ren-in" : `tag-del-${ask.tag}`;
    setAsk(null);
  };

  return (
    <>
      {head}
      <Panel>
        <div className="tool">
          <div className="f grow">
            <label htmlFor="tg-q">Find a tag</label>
            <input id="tg-q" className="field" type="search" autoComplete="off" value={find} onChange={(e) => (setFind(e.target.value), setPage(1))} />
          </div>
          <p className="hint">
            {tags.length} {tags.length === 1 ? "tag" : "tags"}. To add one, add it to a memory.
          </p>
        </div>
        {[err, said].filter(Boolean).map((text) => (
          <div key={text} className="errbox" role="alert">
            {text}
          </div>
        ))}
        {/* Stacked by its own width, so each tag is a card at 400 px. */}
        <div className="mm-tbox">
          <div className="tw2">
            <table className="ptab mm-list mm-fixed" data-testid="tags-list">
              <caption className="vh">Tags</caption>
              <colgroup>
                <col className="mm-p38" />
                <col className="mm-p12" />
                <col className="mm-p16" />
                <col className="mm-p34" />
                <col className="mm-w180" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Tag</th>
                  <th scope="col" className="mm-num">
                    Yours
                  </th>
                  <th scope="col" className="mm-num">
                    By others
                  </th>
                  <th scope="col">Projects</th>
                  <th scope="col">
                    <span className="vh">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((t) => (
                  <tr key={t.tag}>
                    <td className="name">
                      {renaming?.tag === t.tag ? (
                        <div className="mm-ren">
                          <label className="vh" htmlFor="ren-in">
                            New name for {t.tag}
                          </label>
                          <input
                            id="ren-in"
                            className="field mono"
                            value={renaming.to}
                            aria-invalid={renaming.err !== ""}
                            aria-describedby={renaming.err ? "ren-help ren-err" : "ren-help"}
                            onChange={(e) => setRenaming({ ...renaming, to: e.target.value })}
                            onKeyDown={(e) => keys(e, t.yours)}
                          />
                          <span className="row2">
                            <button type="button" className="btn sm" disabled={busy} onClick={() => save(t.yours)}>
                              Rename
                            </button>
                            <button type="button" className="btn sm" onClick={cancel}>
                              Cancel
                            </button>
                          </span>
                          <span className="hint" id="ren-help">
                            Lowercase letters, digits and -, at most 40 characters. A name in use merges the two.
                          </span>
                          {renaming.err && (
                            <p className="mm-tagerr" id="ren-err" role="alert">
                              <IconWarn />
                              {renaming.err}
                            </p>
                          )}
                        </div>
                      ) : (
                        <button type="button" className={`chip mm-tag${f ? " mm-on" : ""}`} aria-label={`Show memories tagged ${t.tag}`} onClick={() => (askSearchFocus(), (window.location.hash = listOf(t)))}>
                          {t.tag}
                        </button>
                      )}
                    </td>
                    <td className="mm-c mm-num" data-l="Yours">
                      {t.yours}
                    </td>
                    <td className="mm-c mm-num" data-l="By others">
                      {t.others || <span className="muted">0</span>}
                    </td>
                    <td className="mm-c" data-l="Projects">
                      {t.projects.map((p) => p.name).join(", ")}
                    </td>
                    <td className="n mm-c">
                      <span className="row2">
                        {t.yours > 0 ? (
                          <>
                            <button type="button" id={`tag-ren-${t.tag}`} className="btn sm" disabled={busy} aria-label={`Rename ${t.tag}`} onClick={() => ((focus.current = "ren-in"), setRenaming({ tag: t.tag, to: t.tag, err: "" }))}>
                              Rename
                            </button>
                            <button type="button" id={`tag-del-${t.tag}`} className="btn sm bad" disabled={busy} aria-label={`Delete ${t.tag}`} aria-haspopup="dialog" onClick={() => setAsk({ kind: "delete", tag: t.tag, yours: t.yours })}>
                              Delete…
                            </button>
                          </>
                        ) : (
                          <span className="hint">Only on others&apos; memories</span>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      No tag has “{f}” in it.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <Pager id="mm-tags-pager" page={at} pageSize={pageSize} total={rows.length} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
        </div>
        <div className="pm-note">
          <p className="hint">A tag on a project memory another member wrote is theirs, so a rename or delete here leaves it as it is.</p>
        </div>
      </Panel>
      {ask && (
        <Modal
          titleId="tag-ask-t"
          title={ask.kind === "merge" ? `Merge ${ask.tag} into ${ask.to}?` : `Delete the tag ${ask.tag}?`}
          className="sm"
          wrapClass="adminv"
          role="alertdialog"
          describedBy="tag-ask-d"
          onClose={closeAsk}
        >
          <div className="sbody" id="tag-ask-d">
            <div className="callout mm-ask">
              <IconWarn className="wicon" />
              <p>
                {ask.kind === "merge"
                  ? `${ask.to} is already in use. ${ask.yours} of your memories with ${ask.tag} get ${ask.to} instead, each as a new version.`
                  : `It comes off ${ask.yours} of your ${ask.yours === 1 ? "memory" : "memories"}, each as a new version. Other members' memories keep it.`}
              </p>
            </div>
            {ask.kind === "merge" && (
              <p className="mm-warnline">
                <IconWarn />
                Merging {ask.tag} into {ask.to} cannot be reversed. The two tags become one, and they cannot be told apart again.
              </p>
            )}
          </div>
          <div className="sfoot">
            <button
              type="button"
              className={`btn ${ask.kind === "merge" ? "pri" : "bad"}`}
              disabled={busy}
              onClick={() => void (ask.kind === "merge" ? rename(ask.tag, ask.to, true) : change(() => api.deleteTag(ask.tag), ask.tag, "Tag deleted", (n) => `${ask.tag} is off ${n} of your memories.`))}
            >
              {ask.kind === "merge" ? `Merge into ${ask.to}` : "Delete tag"}
            </button>
            <button type="button" className="btn" onClick={closeAsk}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
