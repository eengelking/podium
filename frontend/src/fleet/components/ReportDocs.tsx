import { useCallback, useEffect, useRef, useState } from "react";
import { ownsSession } from "../respond";
import { RespondError } from "../respondApi";
import { useReadingPing } from "../sessionReads";
import { usePersonLeft } from "../signInTurn";
import { useRespond } from "../useRespond";
import { reporterBelow } from "../logic";
import type { AgentView, SessionView } from "../types";
import { Markdown } from "./Markdown";
import { Modal } from "./Modal";
import { reporterVersionLabel } from "../versionLabel";

// The agent panel's Report group: two buttons that open the task prompt and the final answer in a
// modal, rendered as markdown (issue #97, mockup/podium-prompt-modal.html). The full text is fetched
// when a modal opens; it is not part of the state the server streams.

type Kind = "prompt" | "answer";
interface AgentTexts {
  prompt: string | null;
  answer: string | null;
}
export type FetchText = (sessionId: string, agentId: string) => Promise<AgentTexts>;

const FULL_TEXT_REPORTER_MINOR = 10;

const defaultFetchText: FetchText = async (sessionId, agentId) => {
  const res = await fetch(`/api/fleet/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/text`);
  // The whole text is the person's own content: only the session's owner or an Admin, signed in, gets it (#1082).
  if (!res.ok) throw new RespondError(res.status, (await res.json().catch(() => ({}))) as Record<string, unknown>);
  return (await res.json()) as AgentTexts;
};

const TITLE: Record<Kind, string> = { prompt: "Task prompt", answer: "Final answer" };

type Load = { state: "idle" } | { state: "loading" } | { state: "ready"; texts: AgentTexts } | { state: "failed" } | { state: "refused"; status: 401 | 403 };

function chars(a: AgentView, kind: Kind): number {
  return (kind === "prompt" ? a.promptChars : a.answerChars) ?? 0;
}
function excerptOf(a: AgentView, kind: Kind): string {
  return (kind === "prompt" ? a.promptExcerpt : a.answerExcerpt) ?? "";
}

function DocButton(props: { kind: Kind; a: AgentView; onOpen: (kind: Kind, from: HTMLButtonElement) => void }) {
  const { kind, a } = props;
  const full = chars(a, kind);
  const has = full > 0 || excerptOf(a, kind) !== "";
  const unfinished = kind === "answer" && (a.status === "running" || a.status === "queued");
  const meta = full > 0 ? `${full.toLocaleString("en-US")} chars` : has ? "excerpt only" : unfinished ? "not finished" : "not reported";
  return (
    <button type="button" className="docbtn" disabled={!has} aria-haspopup="dialog" onClick={(e) => props.onOpen(kind, e.currentTarget)}>
      <svg className="ic" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        {kind === "prompt" ? (
          <>
            <path d="M3 2.5h7l3 3v8H3z" />
            <path d="M5.5 7h5M5.5 9.5h5M5.5 12h3" />
          </>
        ) : (
          <>
            <circle cx="8" cy="8" r="5.5" />
            <path d="m5.5 8.2 1.8 1.8 3.3-3.6" />
          </>
        )}
      </svg>
      <span className="t">{TITLE[kind]}</span>
      <span className="m">{meta}</span>
    </button>
  );
}

export function ReportDocs(props: { s: SessionView; a: AgentView; fetchText?: FetchText }) {
  const { s, a } = props;
  const fetchText = props.fetchText ?? defaultFetchText;
  const [open, setOpen] = useState<Kind | null>(null);
  const [load, setLoad] = useState<Load>({ state: "idle" });
  const opener = useRef<HTMLButtonElement | null>(null);
  const fetchRef = useRef(fetchText);
  fetchRef.current = fetchText;
  const request = useRef(0);
  // An Admin's open read of another person's agent keeps that person's notice alive (#1082); the fetch itself was recorded by the route.
  const me = useRespond()?.me;
  const readingOthers = open !== null && load.state === "ready" && !!me?.signedIn && me.admin === true && !!s.owner && s.owner !== "Admin" && !ownsSession(s, me);
  useReadingPing("text", s.id, a.id, readingOthers);

  const onOpen = useCallback(
    (kind: Kind, from: HTMLButtonElement) => {
      opener.current = from;
      setOpen(kind);
      if (chars(a, kind) > 0) {
        const mine = ++request.current;
        setLoad({ state: "loading" });
        fetchRef.current(s.id, a.id).then(
          (texts) => mine === request.current && setLoad({ state: "ready", texts }),
          (err) => {
            if (mine !== request.current) return;
            setLoad(err instanceof RespondError && (err.status === 401 || err.status === 403) ? { state: "refused", status: err.status } : { state: "failed" });
          },
        );
      } else {
        request.current++;
        setLoad({ state: "idle" });
      }
    },
    [s.id, a.id, a],
  );

  const close = useCallback(() => {
    request.current++;
    setOpen(null);
    setLoad({ state: "idle" });
    opener.current?.focus();
  }, []);

  // The person who opened it left (#1547): the text is theirs to have read, so it closes. Opening it again is a read of its own.
  usePersonLeft(() => {
    request.current++;
    setOpen(null);
    setLoad({ state: "idle" });
  });

  // A different agent selected under an open modal closes it.
  useEffect(() => {
    setOpen(null);
    setLoad({ state: "idle" });
  }, [s.id, a.id]);

  return (
    <>
      <span className="lab">Report</span>
      <div className="docbtns">
        <DocButton kind="prompt" a={a} onOpen={onOpen} />
        <DocButton kind="answer" a={a} onOpen={onOpen} />
      </div>
      {open && <DocModal kind={open} s={s} a={a} load={load} onClose={close} />}
    </>
  );
}

/** Why the full text is not shown (#1082): nobody is signed in (401), or the person is neither the session's owner nor an Admin (403). The excerpt stays. */
export function refusedNote(status: 401 | 403, owner: string | null): string {
  const adminOwned = owner === null || owner === "Admin";
  const who = adminOwned ? "an Admin" : `${owner} or an Admin`;
  return status === 401 ? `Sign in as ${who} to open the full text. Showing the first 400 characters.` : `Only ${adminOwned ? "an Admin" : `${owner} and the Admin`} can open the full text. Showing the first 400 characters.`;
}

function DocModal(props: { kind: Kind; s: SessionView; a: AgentView; load: Load; onClose: () => void }) {
  const { kind, s, a, load } = props;
  const [copied, setCopied] = useState(false);

  const fullText = load.state === "ready" ? load.texts[kind] : null;
  const excerpt = excerptOf(a, kind);
  const text = fullText ?? excerpt;
  const isExcerpt = fullText === null && load.state !== "loading";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // no clipboard here: the button just does nothing
    }
  };

  let note: string | null = null;
  if (load.state === "failed") note = "Could not load the full text. Showing the first 400 characters.";
  else if (load.state === "refused") note = refusedNote(load.status, s.owner);
  else if (isExcerpt && excerpt) {
    note = "Showing the first 400 characters.";
    if (s.reporter === "mod") {
      note += reporterBelow(s, FULL_TEXT_REPORTER_MINOR)
        ? ` The full text needs podium-reporter 0.10.0 or later. This session reports ${reporterVersionLabel(s)}. Run claude plugin update podium-reporter@eengelking-marketplace, then /reload-plugins in that session.`
        : " To see the full text, turn on the fullPrompts option (Send full prompts and answers) of podium-reporter.";
    }
  }

  return (
    <Modal
      titleId="reportTitle"
      title={TITLE[kind]}
      sub={`${a.description} · ${a.type}`}
      onClose={props.onClose}
      actions={
        <button type="button" className="copy" onClick={copy} disabled={!text}>
          {copied ? "Copied" : "Copy"}
        </button>
      }
    >
      <div className="mb" tabIndex={0}>
        {load.state === "loading" ? <p className="muted">Loading…</p> : text ? <Markdown source={text} /> : <p className="muted">Not available.</p>}
        {note && <p className="mnote">{note}</p>}
      </div>
    </Modal>
  );
}
