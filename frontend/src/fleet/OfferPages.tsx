// Memories offered to one member, in My memories (#1405, SPEC 13.3, 13.8 and 13.11, mockup/podium-my-memories.html "Inbox"): the Inbox with Received and Sent, the one offer read in full under a warning that another person wrote it,
// Save, Decline and Block, Withdraw for an offer the person sent, the Blocked senders, and the Offer dialog on one of the person's own memories. The text of an offer is another person's: it is drawn as a text node, never as
// markup, and nothing in it is followed. There is no Admin read of an offer: the routes refuse the admin secret, so an Admin sees only their own Inbox, and there is nothing here to tell anyone about.
// The sender is never told how an offer ended, so Sent has waiting and closed and nothing else. Every list reads again when the stream's content-free `brain` counter moves (at most once a second).
// The text of an offer is read as Markdown in a quote box (the renderer builds elements, never markup). Saving asks which project the copy goes to (the offer's own first, Global for a user or feedback memory), and the person may change the
// description, the tags and the text of their copy first (#1676, mockup/podium-align-my-memories.html sections 19 and 20). What the person did is told in the lower-right notice.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel } from "./admin/Page";
import { Blank } from "./components/Blank";
import { Markdown } from "./components/Markdown";
import { IconClock, IconOff, IconWarn, IconX } from "./components/Icons";
import { Modal } from "./components/Modal";
import { dropNotice, raiseNotice } from "./components/noticeStore";
import { Tip } from "./components/Tip";
import { codeOf, hashOf, plural, refusalOf, useLive } from "./memoriesView";
import { whenOf } from "./recordLines";
import { dayWords } from "./requestParts";
import { BODY_MAX, Count, DESC_MAX, ProjectPick, TagEditor, TagLine, TipButton, type ProjectChoice, type TagCount } from "./offerEdit";
import type { OfferDetail, OfferSummary, OffersApi, SentOffer } from "./respondApi";
import "./offerPages.css";

/** A confirmation of what the person just did, in the lower-right notice: its title in bold, the line, and a link when there is somewhere to go. The words are the mockup's. */
function tellOf(id: string, title: string, text: string, go?: { label: string; href: string }): void {
  raiseNotice({
    id,
    severity: "info",
    name: title,
    reply: true,
    onClose: () => dropNotice(id),
    body: (
      <>
        <b>{title}.</b> {text}
      </>
    ),
    actions: go ? (
      <a className="btn sm" href={go.href} onClick={() => dropNotice(id)}>
        {go.label}
      </a>
    ) : undefined,
  });
}

/** What the person has changed in their copy of one offer, kept while they look at others. `editing` is the form open; `edited` is set by Done editing and is what the list row says. */
interface Draft {
  description: string;
  tags: string[];
  body: string;
  editing: boolean;
  edited: boolean;
}

/** "2 hours ago", "yesterday", "3 days ago": how long ago an offer came, in the words of the mockup. */
function sinceWords(at: number, now: number): string {
  const hours = Math.floor((now - at) / 3_600_000);
  if (hours < 1) return "less than an hour ago";
  if (hours < 20) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  if (hours < 48) return "yesterday";
  return `${Math.round(hours / 24)} days ago`;
}

/** The people the Offer dialog lists before the search box appears (a long project's members are searched, as the mockup's note says). */
const SEARCH_FROM = 8;

/** The count the menu shows beside Inbox: the offers that wait for the person. Not shown as zero while it cannot be read. */
export function useInboxCount(api: OffersApi, rev: number, on: boolean): number {
  const [n, setN] = useState(0);
  const load = useCallback(async () => {
    if (!on) return;
    try {
      setN((await api.inbox(1, 1)).total);
    } catch {
      // The page says why when it is opened.
    }
  }, [api, on]);
  useLive(rev, load, String(on));
  return n;
}

/** A yes-or-no question with a button that does it, and the refusal in words when it fails. */
function Ask({
  id,
  title,
  sub,
  text,
  yes,
  bad,
  warn,
  onYes,
  onClose,
}: {
  id: string;
  title: string;
  sub?: string;
  text: ReactNode;
  yes: string;
  bad?: boolean;
  /** Draws the question as the warning callout of the board's section 20. */
  warn?: boolean;
  onYes: () => Promise<void>;
  onClose: () => void;
}) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const no = useRef<HTMLButtonElement>(null);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onYes();
    } catch (e) {
      setErr(refusalOf(e));
      setBusy(false);
    }
  };
  return (
    <Modal titleId={`${id}-h`} title={title} sub={sub} onClose={onClose} className="sm mm-form" wrapClass="adminv" role="alertdialog" describedBy={`${id}-d`} initialFocus={no}>
      <div className="sbody">
        {warn ? (
          <div className="callout mm-ask" id={`${id}-d`}>
            <IconWarn className="wicon" />
            <p>{text}</p>
          </div>
        ) : (
          <p id={`${id}-d`} className="mm-nomargin">
            {text}
          </p>
        )}
        {err && (
          <div className="mm-ferr" role="alert" data-testid="offer-ask-err">
            <IconX />
            <span>{err}</span>
          </div>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className={bad ? "btn bad" : "btn pri"} disabled={busy} data-testid="offer-ask-yes" onClick={() => void go()}>
          {yes}
        </button>
        <button ref={no} type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** The Inbox page: Received and Sent, the blocked senders, and what the person did last. */
export function InboxPage({ api, rev, now, selected, sent: startOnSent }: { api: OffersApi; rev: number; now: number; selected: string | null; sent: boolean }) {
  const [tab, setTab] = useState<"received" | "sent">(startOnSent ? "sent" : "received");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sentPage, setSentPage] = useState(1);
  const [received, setReceived] = useState<{
    total: number;
    page: number;
    pageSize: number;
    rows: OfferSummary[];
  } | null>(null);
  const [sent, setSent] = useState<{
    total: number;
    page: number;
    pageSize: number;
    rows: SentOffer[];
    limit: number;
  } | null>(null);
  const [err, setErr] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [used, setUsed] = useState<TagCount[]>([]);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const blockedOpener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    // The address names the tab (a notice's link, the Sent link): a change of address moves to it.
    setTab(startOnSent ? "sent" : "received");
  }, [startOnSent]);
  const load = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([api.inbox(page, pageSize), api.sent(sentPage, pageSize)]);
      setReceived(r);
      setSent(s);
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, page, pageSize, sentPage]);
  const reload = useLive(rev, load, `${page}|${pageSize}|${sentPage}`);
  useEffect(() => {
    // The tags the person has used are the tag editor's suggestions; without them it still takes a typed tag.
    let live = true;
    api
      .tags()
      .then((r) => live && setUsed(r.tags))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api]);
  useEffect(() => {
    // A page that was the last and has emptied (an answer, a withdrawal) shows the one before it.
    if (received && received.rows.length === 0 && received.total > 0 && page > 1) setPage(page - 1);
    if (sent && sent.rows.length === 0 && sent.total > 0 && sentPage > 1) setSentPage(sentPage - 1);
  }, [received, sent, page, sentPage]);
  const waiting = sent ? sent.rows.filter((s) => s.state === "waiting").length : 0;
  const tabs = (
    <span className="seg" role="group" aria-label="Offers">
      <button type="button" aria-pressed={tab === "received"} data-testid="inbox-tab-received" onClick={() => setTab("received")}>
        Received ({received?.total ?? 0})
      </button>
      <button type="button" aria-pressed={tab === "sent"} data-testid="inbox-tab-sent" onClick={() => setTab("sent")}>
        Sent ({waiting} waiting)
      </button>
    </span>
  );
  let body: ReactNode;
  if (err && !received) {
    body = (
      <div className="errbox" role="alert">
        {err}
      </div>
    );
  } else if (!received || !sent) body = <p className="hint">Loading…</p>;
  else if (tab === "sent") body = <SentOffers api={api} data={sent} now={now} onPage={setSentPage} onSize={(s) => (setPageSize(s), setPage(1), setSentPage(1))} onDone={() => void reload()} />;
  else if (received.rows.length === 0) body = <Blank title="No offers">When a member of one of your projects offers you a memory, it shows here for 30 days.</Blank>;
  else {
    const pick = received.rows.find((o) => o.id === selected) ?? received.rows[0]!;
    const draft = drafts[pick.id];
    const setDraft = (id: string, next: Draft) => setDrafts((cur) => ({ ...cur, [id]: next }));
    body = (
      <div className="panel mm-inbox of-inbox">
        <nav className="mm-ilist" aria-label="Offers">
          <p className="mm-ilh" data-testid="inbox-count">
            {plural(received.total, "offer", "offers")}
          </p>
          <ul>
            {received.rows.map((o) => (
              <li key={o.id}>
                <a className="mm-irow" href={hashOf({ view: "inbox", id: o.id })} aria-current={o.id === pick.id ? "true" : undefined} data-testid="inbox-row">
                  <span className="mm-iname">{o.name}</span>
                  <span className="mm-imeta">
                    {o.from.name}, {sinceWords(o.at, now)}. {o.type}
                    {drafts[o.id]?.edited ? ". Edited by you" : ""}
                  </span>
                </a>
              </li>
            ))}
          </ul>
          <Pager id="inbox-pager" page={received.page} pageSize={received.pageSize} total={received.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1), setSentPage(1))} />
        </nav>
        <ReceivedOffer key={pick.id} api={api} row={pick} now={now} draft={draft} used={used} onDraft={(next) => setDraft(pick.id, next)} onDone={() => void reload()} />
      </div>
    );
  }
  return (
    <>
      <PageHeader
        title="Inbox"
        lead={
          tab === "sent"
            ? "Memories you offered to one member. They can save or decline one until it expires, and you can withdraw one until then."
            : "Memories other members offered to you. Nothing here reaches your agents until you save it."
        }
        actions={
          <div className="row2">
            {tabs}
            <button
              type="button"
              className="btn"
              aria-haspopup="dialog"
              data-testid="inbox-blocked"
              onClick={(e) => {
                blockedOpener.current = e.currentTarget;
                setBlockedOpen(true);
              }}
            >
              Blocked senders
            </button>
          </div>
        }
      />
      {err && received && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      {body}
      {blockedOpen && <BlockedSenders api={api} onClose={() => (setBlockedOpen(false), blockedOpener.current?.focus())} onDone={() => void reload()} />}
    </>
  );
}

/** The offer picked: who wrote it, the whole text under the warning, and Save, Edit before saving, Decline and Block. The person's changes to their copy (`draft`) are kept by the page, so they stay while another offer is read. */
function ReceivedOffer({
  api,
  row,
  now,
  draft,
  used,
  onDraft,
  onDone,
}: {
  api: OffersApi;
  row: OfferSummary;
  now: number;
  draft: Draft | undefined;
  used: TagCount[];
  onDraft: (draft: Draft) => void;
  onDone: () => void;
}) {
  const [d, setD] = useState<OfferDetail | null>(null);
  const [err, setErr] = useState("");
  const [asking, setAsking] = useState<null | "save" | "decline" | "block">(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const descField = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    let live = true;
    api
      .detail(row.id)
      .then((r) => live && (setD(r.offer), setErr("")))
      .catch((e) => live && setErr(refusalOf(e)));
    return () => {
      live = false;
    };
  }, [api, row.id]);
  const ask = (which: "save" | "decline" | "block", el: HTMLButtonElement) => {
    opener.current = el;
    setAsking(which);
  };
  const close = () => (setAsking(null), opener.current?.focus());
  const from = row.from.name;
  /** What the person's copy holds now: their changes where there are any, the offer's own words otherwise. */
  const base = (): Draft =>
    draft ?? {
      description: d?.description ?? row.description,
      tags: [...(d?.tags ?? row.tags)],
      body: d?.body ?? "",
      editing: false,
      edited: false,
    };
  const cur = base();
  const editing = Boolean(draft?.editing);
  const description = draft ? draft.description : row.description;
  const tags = draft ? draft.tags : row.tags;
  const text = draft ? draft.body : (d?.body ?? "");
  return (
    <section className="mm-idet" aria-labelledby="off-h" data-testid="inbox-detail">
      <div className="dhead">
        <div>
          <h2 id="off-h" className="mono">
            {row.name}
          </h2>
          <p className="hint">
            From {from} in {row.project}, {sinceWords(row.at, now)}. A {row.type} memory. It leaves your Inbox on {dayWords(row.expiresAt)} if you do nothing.
          </p>
        </div>
      </div>
      <div className="warnbar" role="note" data-testid="inbox-warning">
        <span className="tx">
          <b>Written by another person.</b> Text like this can try to steer your agents. Read all of it before you save it.
        </span>
      </div>
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      {!d && !err && <p className="hint mm-pad">Loading…</p>}
      {d && editing && (
        <form className="mm-pad of-edit" onSubmit={(e) => e.preventDefault()} noValidate>
          <div className="f">
            <label htmlFor="oe-desc">Description</label>
            <input ref={descField} id="oe-desc" className="field" value={cur.description} data-testid="inbox-edit-desc" onChange={(e) => onDraft({ ...cur, description: e.target.value })} />
            <span className="hint">
              <Count len={cur.description.length} max={DESC_MAX} />
            </span>
          </div>
          <div className="f">
            <span className="mm-flabel">Tags</span>
            <TagEditor tags={cur.tags} onChange={(next) => onDraft({ ...cur, tags: next })} used={used} label={row.name} />
          </div>
          <div className="f">
            <label htmlFor="oe-body">Text</label>
            <textarea id="oe-body" className="field mm-mid" value={cur.body} data-testid="inbox-edit-body" onChange={(e) => onDraft({ ...cur, body: e.target.value })} />
            <span className="hint">
              <Count len={cur.body.length} max={BODY_MAX} />
            </span>
          </div>
          <p className="hint">Your edits are saved with your copy. {from}&apos;s memory does not change.</p>
        </form>
      )}
      {d && !editing && (
        <div className="mm-ibody">
          <p className="mm-idesc" data-testid="inbox-desc">
            {description}
          </p>
          <div className="mm-quote" tabIndex={0} role="region" aria-label="The offered text" /* NOSONAR S6845: a focusable scroll region, by design */>
            <div className="mm-body" data-testid="inbox-body">
              <Markdown source={text} breaks headingFrom={3} />
            </div>
          </div>
          {d.resources.map((r) => (
            <div key={r.name} className="mm-quote" data-testid="inbox-resource">
              <p className="hint">
                <b>{r.name}</b> {r.description}
              </p>
              <pre className="mm-text">{r.content}</pre>
            </div>
          ))}
          <TagLine
            tags={tags}
            used={used}
            label={row.name}
            onSave={(next) => (onDraft({ ...cur, tags: next, edited: true }), tellOf(`offer-tags-${row.id}`, "Tags changed", "They are saved with your copy when you save it."))}
          />
        </div>
      )}
      <div className="mm-decide">
        <div className="row2">
          {editing ? (
            <button
              type="button"
              className="btn pri"
              data-testid="inbox-edit-done"
              onClick={(e) => {
                onDraft({ ...cur, editing: false, edited: true });
                // The button goes with the form: focus goes to the one that opens it again.
                const where = e.currentTarget.closest(".mm-idet");
                requestAnimationFrame(() => where?.querySelector<HTMLButtonElement>('[data-testid="inbox-edit"]')?.focus());
              }}
            >
              Done editing
            </button>
          ) : (
            <>
              <TipButton tip="Choose a project. It becomes your own copy, and your agents there can use it.">
                {(tip) => (
                  <button type="button" className="btn pri" disabled={!d} aria-haspopup="dialog" aria-describedby={tip} data-testid="inbox-save" onClick={(e) => ask("save", e.currentTarget)}>
                    Save…
                  </button>
                )}
              </TipButton>
              <TipButton tip={`Change the description, tags or text first. ${from}'s memory does not change.`}>
                {(tip) => (
                  <button
                    type="button"
                    className="btn"
                    disabled={!d}
                    aria-describedby={tip}
                    data-testid="inbox-edit"
                    onClick={() => {
                      if (d)
                        onDraft({
                          ...(draft ?? {
                            description: d.description,
                            tags: [...d.tags],
                            body: d.body,
                            edited: false,
                          }),
                          editing: true,
                        });
                      requestAnimationFrame(() => descField.current?.focus());
                    }}
                  >
                    Edit before saving
                  </button>
                )}
              </TipButton>
            </>
          )}
          <TipButton tip="It leaves your Inbox, and nothing is saved.">
            {(tip) => (
              <button type="button" className="btn" aria-haspopup="dialog" aria-describedby={tip} data-testid="inbox-decline" onClick={(e) => ask("decline", e.currentTarget)}>
                Decline…
              </button>
            )}
          </TipButton>
          <TipButton tip={`${from}'s offers stop reaching you. You can unblock them later.`}>
            {(tip) => (
              <button type="button" className="btn bad" aria-haspopup="dialog" aria-describedby={tip} data-testid="inbox-block" onClick={(e) => ask("block", e.currentTarget)}>
                Block {from}…
              </button>
            )}
          </TipButton>
        </div>
      </div>
      {asking === "save" && d && (
        <SaveOffer
          api={api}
          row={row}
          edited={Boolean(draft?.edited)}
          onClose={close}
          onSave={async (to) => {
            const made = await api.accept(row.id, {
              ...(draft
                ? {
                    description: draft.description,
                    tags: draft.tags,
                    body: draft.body,
                  }
                : {}),
              project: to.id,
            });
            setAsking(null);
            tellOf(`offer-saved-${row.id}`, `Saved to ${to.name}`, `${row.name} is your own copy now.`, {
              label: "Open it",
              href: hashOf({ view: "memory", id: made.memory.id }),
            });
            onDone();
          }}
        />
      )}
      {asking === "decline" && (
        <Ask
          id="of-decline"
          title={`Decline ${row.name}?`}
          text="It leaves your Inbox, and nothing is saved."
          yes="Decline"
          warn
          onClose={close}
          onYes={async () => {
            await api.decline(row.id);
            setAsking(null);
            tellOf(`offer-declined-${row.id}`, "Declined", `${from}'s offer is gone.`);
            onDone();
          }}
        />
      )}
      {asking === "block" && (
        <Ask
          id="of-block"
          title={`Block ${from}?`}
          text={`${from}'s offers stop reaching you, and ${from} is not told. You can unblock them from Blocked senders.`}
          yes={`Block ${from}`}
          bad
          onClose={close}
          onYes={async () => {
            const r = await api.block(row.id);
            setAsking(null);
            tellOf(`offer-blocked-${r.blocked.personId}`, `${r.blocked.name} blocked`, "Their offers no longer reach you.");
            onDone();
          }}
        />
      )}
    </section>
  );
}

/**
 * Save an offer (mockup section 20): which project the copy goes to, searched, with the offer's own first and Global for a user or feedback memory; what saving means; then "Save to <project>" and Cancel. The person's projects are asked when the
 * dialog opens, and the offer's own is listed even if that list cannot be read.
 */
function SaveOffer({
  api,
  row,
  edited,
  onClose,
  onSave,
}: {
  api: OffersApi;
  row: OfferSummary;
  edited: boolean;
  onClose: () => void;
  onSave: (to: { id: number | null; name: string }) => Promise<void>;
}) {
  const [projects, setProjects] = useState<{ id: number; name: string }[] | null>(null);
  const [to, setTo] = useState<number | null>(row.projectId);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const escapeRef = useRef<(() => boolean) | null>(null);
  const global = row.type === "user" || row.type === "feedback";
  useEffect(() => {
    let live = true;
    api
      .projects()
      .then((r) => live && setProjects(r.projects))
      .catch(() => live && setProjects([]));
    return () => {
      live = false;
    };
  }, [api]);
  const list = projects ?? [];
  const choices: ProjectChoice[] = [
    ...(list.some((p) => p.id === row.projectId) ? list : [{ id: row.projectId, name: row.project }, ...list]).map((p) => ({
      id: p.id as number | null,
      name: p.name,
      sub: p.id === row.projectId ? "The offer's project" : "",
      off: "",
    })),
    {
      id: null,
      name: "Global",
      sub: global ? "For every project" : "",
      off: global ? "" : "Only for user and feedback memories",
    },
  ];
  const chosen = choices.find((c) => c.id === to) ?? choices[0]!;
  const go = async () => {
    setBusy(true);
    try {
      await onSave(chosen);
    } catch (e) {
      setErr(refusalOf(e));
      setBusy(false);
    }
  };
  const hint =
    to === null
      ? "A Global memory is personal and goes with you into every project."
      : to !== row.projectId
        ? `It was offered in ${row.project}. Your agents in ${chosen.name} will get it instead.`
        : "Your agents in this project will get it.";
  return (
    <Modal
      titleId="of-save-h"
      title={`Save ${row.name}`}
      sub={`Offered by ${row.from.name}`}
      onClose={onClose}
      onEscape={() => escapeRef.current?.() ?? false}
      className="sm mm-form"
      wrapClass="adminv"
    >
      <div className="sbody">
        <div className="f">
          <ProjectPick id="save-to" choices={choices} value={to} onPick={(c) => setTo(c.id)} escapeRef={escapeRef} />
          <span className="hint" data-testid="save-hint">
            {hint}
          </span>
        </div>
        <div className="callout mm-ask mm-gap">
          <IconWarn className="wicon" />
          <p>
            It is saved with your memories as your own copy
            {edited ? ", with your edits" : ""}. It may be written into your local memory files, and the harness may load it into your sessions. {row.from.name}&apos;s later changes do not reach it.
          </p>
        </div>
        {err && (
          <div className="mm-ferr" role="alert" data-testid="offer-ask-err">
            <IconX />
            <span>{err}</span>
          </div>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" disabled={busy} data-testid="offer-ask-yes" onClick={() => void go()}>
          Save to {chosen.name}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** The offers the person sent, as a table: waiting or closed, and Withdraw while one waits. The sender is never told whether it was saved, declined or expired. */
function SentOffers({
  api,
  data,
  now,
  onPage,
  onSize,
  onDone,
}: {
  api: OffersApi;
  data: {
    total: number;
    page: number;
    pageSize: number;
    rows: SentOffer[];
    limit: number;
  };
  now: number;
  onPage: (p: number) => void;
  onSize: (s: number) => void;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState<SentOffer | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  if (data.total === 0) return <Blank title="You have not offered any memories">Offer one from its page, with Offer to a member.</Blank>;
  return (
    <>
      <Panel>
        <div className="mm-tbox">
          <div className="tw2">
            <table className="ptab mm-list mm-fixed" aria-label="Offers you sent" data-testid="sent-list">
              <colgroup>
                <col />
                <col className="mm-w110" />
                <col className="mm-w130" />
                <col className="mm-w190" />
                <col className="mm-w130" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Memory</th>
                  <th scope="col">To</th>
                  <th scope="col">Sent</th>
                  <th scope="col">State</th>
                  <th scope="col">
                    <span className="vh">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((s) => (
                  <tr key={s.id} data-testid="sent-row">
                    <td className="name">
                      <div className="mm-cell">
                        <a className={s.memoryName === "" ? "mm-open" : "mm-open mono"} href={hashOf({ view: "memory", id: s.memoryId })}>
                          {s.memoryName === "" ? `A memory in ${s.project}` : s.memoryName}
                        </a>
                        {s.versionAt !== null && <span className="mm-desc">The version of {dayWords(s.versionAt)}</span>}
                      </div>
                    </td>
                    <td className="mm-c" data-l="To">
                      {s.to.name}
                    </td>
                    <td className="mm-c" data-l="Sent">
                      {whenOf(s.at)}
                    </td>
                    <td className="mm-c" data-l="State">
                      {s.state === "waiting" ? (
                        <>
                          <span className="badge soon">
                            <IconClock />
                            Waiting
                          </span>
                          <span className="hint mm-dd">Expires {dayWords(s.expiresAt)}</span>
                        </>
                      ) : (
                        <Tip className="mm-tipw" text={`${s.to.name} saved or declined it, or it expired. Podium does not tell you which.`}>
                          <span className="badge off">
                            <IconOff />
                            Closed
                          </span>
                        </Tip>
                      )}
                    </td>
                    <td className="n">
                      {s.state === "waiting" && (
                        <TipButton tip={`${s.to.name} no longer sees it. Your memory does not change.`}>
                          {(d) => (
                            <button
                              type="button"
                              className="btn sm"
                              aria-haspopup="dialog"
                              aria-describedby={d}
                              data-testid="sent-withdraw"
                              aria-label={`Withdraw the offer to ${s.to.name}`}
                              onClick={(e) => {
                                opener.current = e.currentTarget;
                                setAsking(s);
                              }}
                            >
                              Withdraw…
                            </button>
                          )}
                        </TipButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager id="sent-pager" page={data.page} pageSize={data.pageSize} total={data.total} onPage={onPage} onSize={onSize} />
        </div>
        {asking && (
          <Ask
            id="of-withdraw"
            title={`Withdraw the offer to ${asking.to.name}?`}
            text={`${asking.to.name} no longer sees ${asking.memoryName === "" ? "it" : asking.memoryName} in their Inbox. Your memory does not change, and you can offer it again.`}
            yes="Withdraw"
            warn
            onClose={() => (setAsking(null), opener.current?.focus())}
            onYes={async () => {
              await api.withdraw(asking.id);
              setAsking(null);
              tellOf(`offer-withdrawn-${asking.id}`, "Withdrawn", `${asking.to.name} no longer sees it.`);
              onDone();
            }}
          />
        )}
      </Panel>
      <p className="hint of-sentlimit" data-testid="sent-limit">
        You can have {data.limit} offers waiting at once.
      </p>
    </>
  );
}

/** The senders the person blocked, and Unblock. */
function BlockedSenders({ api, onClose, onDone }: { api: OffersApi; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<{ personId: number; name: string; at: number }[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .blocks()
      .then((r) => live && setRows(r.blocked))
      .catch((e) => live && setErr(refusalOf(e)));
    return () => {
      live = false;
    };
  }, [api]);
  const unblock = async (personId: number) => {
    setBusy(true);
    try {
      await api.unblock(personId);
      setRows((cur) => (cur ?? []).filter((r) => r.personId !== personId));
      setErr("");
      onDone();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="bl-h" title="Blocked senders" className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        {rows === null && !err && <p className="hint">Loading…</p>}
        {rows !== null && rows.length === 0 && (
          <p className="hint" data-testid="blocked-none">
            Nobody. Block a sender from one of their offers.
          </p>
        )}
        {rows !== null && rows.length > 0 && (
          <ul className="mm-rows" data-testid="blocked-list">
            {rows.map((r) => (
              <li key={r.personId}>
                <div>{r.name}</div>
                <button type="button" className="btn sm" disabled={busy} aria-label={`Unblock ${r.name}`} data-testid="blocked-unblock" onClick={() => void unblock(r.personId)}>
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        )}
        {err && (
          <div className="mm-ferr" role="alert" data-testid="blocked-err">
            <IconX />
            <span>{err}</span>
          </div>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/**
 * Offer one of the person's own memories to one member of its project, at the version they are looking at (SPEC 13.3). The members are those of the memory's project, from the server; a long list is searched.
 * The dialog says what happens: the member gets a copy of this version to read, then save or decline, for 30 days, and the person can withdraw it until then.
 */
export function OfferDialog({
  api,
  memory,
  onClose,
  onDone,
}: {
  api: OffersApi;
  memory: {
    id: string;
    name: string;
    version: string;
    projectId: number;
    projectName: string;
  };
  onClose: () => void;
  onDone: (to: string) => void;
}) {
  const [members, setMembers] = useState<{ id: number; name: string }[] | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .members(memory.projectId)
      .then((r) => live && setMembers(r.members))
      .catch((e) => live && (setMembers([]), setErr(refusalOf(e))));
    return () => {
      live = false;
    };
  }, [api, memory.projectId]);
  const shown = (members ?? []).filter((m) => m.name.toLowerCase().includes(q.trim().toLowerCase()));
  const chosen = members?.find((m) => m.id === pick) ?? null;
  const send = async () => {
    if (!chosen || busy) return;
    setBusy(true);
    try {
      await api.offer(memory.id, chosen.id, memory.version);
      onDone(chosen.name);
    } catch (e) {
      const code = codeOf(e);
      setErr(code === "over-limit" ? `${refusalOf(e)} Withdraw one in Inbox > Sent, or wait until one is answered.` : refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="ofd-h" title={`Offer ${memory.name}`} sub={`To one member of ${memory.projectName}`} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <p className="hint">
          They get a copy of this version to read, then save or decline. Your later edits do not reach their copy. It shows in their Inbox for 30 days, and you can withdraw it from Inbox &gt; Sent
          until they answer.
        </p>
        {members === null ? (
          <p className="hint">Loading…</p>
        ) : members.length === 0 ? (
          <p className="hint" data-testid="offer-no-members">
            There is no other member of {memory.projectName} to offer it to.
          </p>
        ) : (
          <fieldset className="mm-fs">
            <legend>The member an offer goes to</legend>
            {members.length >= SEARCH_FROM && (
              <div className="f">
                <label htmlFor="ofd-q">Search members</label>
                <input id="ofd-q" className="field" value={q} data-testid="offer-search" onChange={(e) => setQ(e.target.value)} />
              </div>
            )}
            <ul className="mm-rows" data-testid="offer-members">
              {shown.map((m) => (
                <li key={m.id}>
                  <label className="mm-choice">
                    <input type="radio" name="offer-to" checked={pick === m.id} data-testid="offer-member" onChange={() => setPick(m.id)} />
                    <span>{m.name}</span>
                  </label>
                </li>
              ))}
              {shown.length === 0 && <li className="hint">No member matches “{q}”.</li>}
            </ul>
          </fieldset>
        )}
        {err && (
          <div className="mm-ferr" role="alert" data-testid="offer-err">
            <IconX />
            <span>{err}</span>
          </div>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" aria-disabled={chosen && !busy ? undefined : "true"} data-testid="offer-send" onClick={() => void send()}>
          {chosen ? `Offer to ${chosen.name}` : "Offer"}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
