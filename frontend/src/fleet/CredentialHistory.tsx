// My reporters > replaced credentials (#1434, SPEC 13.13, mockup/podium-memory-notices.html view 5): the notices of a token or a reporter certificate an Admin replaced, and the person's history of them.
// The notices are in the lower-right corner on every page (#1506, #1547), told to the person and to the maintainers of their projects; a line's X hides it in this browser only, so a session that holds the
// new credential cannot clear it anywhere else. The history has no control that changes or removes a line. Nothing here holds a credential.
import { useEffect, useState, type ReactNode } from "react";
import "./chat.css";
import "./admin/admin.css";
import { Panel, Section } from "./admin/Page";
import { Pager } from "./admin/Pager";
import { useCornerNotices } from "./components/noticeStore";
import { useDismissed } from "./sessionReads";
import type { CredentialRecord, CredentialsApi, CredentialsRead } from "./respondApi";

type Kind = CredentialRecord["kind"];

/** "Dana (an Admin)": the admin secret's own name is just "Admin". */
const adminWho = (name: string): string => (name.toLowerCase() === "admin" ? "Admin" : `${name} (an Admin)`);

/** What was done, after the Admin's name: "you" for the person, or the name of the person it was done to. */
function did(kind: Kind, whose: string): string {
  if (kind === "token_issued") return `issued ${whose === "you" ? "you" : whose} a new console token`;
  const of = whose === "you" ? "your" : `${whose}’s`;
  return kind === "token_rotated" ? `rotated ${of} console token` : `reissued ${of} reporter config`;
}

/** What the person is told besides who and when, as the mockup words it. */
const REST: Record<Kind, string> = {
  token_rotated: "Your reporter keeps working.",
  token_issued: "It replaces the revoked one.",
  config_reissued: "Your old certificate stopped working.",
};

const WHAT: Record<Kind, string> = {
  token_rotated: "Console token rotated",
  token_issued: "New console token issued",
  config_reissued: "Reporter config reissued",
};

const byLine = (name: string): string => (name.toLowerCase() === "admin" ? "Admin" : `${name}, an Admin`);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 26 at 2:02 PM": local time, 12-hour, no zone, as the mockup draws it. A formatter of this page's own, so no other page's time changes. */
function onDay(t: number): string {
  const d = new Date(t);
  const h = d.getHours();
  return `${MONTHS[d.getMonth()]} ${d.getDate()} at ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** "Nov 26, 2:02 PM", as the table shows a day. */
const whenOf = (t: number): string => onDay(t).replace(" at ", ", ");

/** "a", "a and b", "a, b and c", "a, b, c and 2 more": the projects a maintainer is told of, at most three named. */
const projectList = (names: readonly string[]): string => {
  const shown = names.slice(0, 3);
  if (names.length > 3) return `${shown.join(", ")} and ${names.length - 3} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : (shown[0] ?? "");
};

interface Line {
  key: string;
  head: string;
  text: string;
  /** The first use of the new credential, not the replacement itself. */
  first?: boolean;
  /** When the server says it happened. */
  at: number;
}

/** The lines of one notice: the first use of the new credential, if it has been used, and then what was done. */
function linesOf(n: CredentialsRead["notices"][number]): Line[] {
  const signIn = n.kind !== "config_reissued";
  const out: Line[] = [];
  if (n.firstUsedAt !== null) {
    out.push({
      key: `credential-first|${n.id}`,
      first: true,
      at: n.firstUsedAt,
      head: signIn ? "First sign-in with the new token." : "First connection with the new certificate.",
      text: `${n.mine ? "" : `${n.personName}, `}${onDay(n.firstUsedAt)}${n.firstUsedDetail ? `, from ${n.firstUsedDetail}` : ""}.`,
    });
  }
  out.push({
    key: `credential|${n.id}`,
    at: n.at,
    head: `${adminWho(n.byName)} ${did(n.kind, n.mine ? "you" : n.personName)} and was shown it.`,
    text: n.mine ? `${onDay(n.at)}. ${REST[n.kind]} If you did not expect this, ask ${n.byName}. This stays in your credential history.` : `${onDay(n.at)}. You are told as a maintainer of ${n.projects.length ? projectList(n.projects) : `a project ${n.personName} is in`}.`,
  });
  return out;
}

/** What the page reads: the notices owed and one page of the person's history, again each time the stream's `credentials` counter moves (never on a timer). */
export function useCredentials(api: CredentialsApi | undefined, on: boolean, rev: number, page: number, pageSize: number): { data: CredentialsRead | null; loadErr: string } {
  const [data, setData] = useState<CredentialsRead | null>(null);
  const [loadErr, setLoadErr] = useState("");
  useEffect(() => {
    if (!on || !api) return;
    let live = true;
    api.read(page, pageSize).then(
      (d) => {
        if (!live) return;
        setData(d);
        setLoadErr("");
      },
      (e: unknown) => {
        if (live) setLoadErr(e instanceof Error ? e.message : "the server did not answer");
      },
    );
    return () => {
      live = false;
    };
  }, [on, api, rev, page, pageSize]);
  useEffect(() => {
    if (!on) {
      setData(null);
      setLoadErr("");
    }
  }, [on]);
  return { data, loadErr };
}

/**
 * The notices: one in the lower-right corner for each line (#1506), the replacement a warning and the first use of the new credential an ordinary notice. A line's X hides it
 * in this browser only; the record and the history stay.
 */
function useCredentialNotes(notices: CredentialsRead["notices"] | undefined): void {
  const dismissed = useDismissed();
  const lines = (notices ?? []).flatMap(linesOf).filter((l) => !dismissed.has(l.key));
  useCornerNotices(
    lines.map((l) => ({
      id: l.key,
      severity: l.first ? "info" : "warn",
      name: l.head,
      testId: "credential-notice",
      at: l.at,
      body: (
        <>
          <b>{l.head}</b> {l.text}
        </>
      ),
      onClose: () => dismissed.dismiss(l.key),
    })),
  );
}

/** "First sign-in Nov 26, 2:09 PM", "First connection Nov 26, 2:20 PM, build-box", or "Not used yet". */
function firstUse(r: CredentialRecord): string {
  if (r.firstUsedAt === null) return "Not used yet";
  return `${r.kind === "config_reissued" ? "First connection" : "First sign-in"} ${whenOf(r.firstUsedAt)}${r.firstUsedDetail ? `, ${r.firstUsedDetail}` : ""}`;
}

/** The person's own history, a page at a time. Nothing here can remove a line. */
function CredentialHistory({ read, loadErr, page, pageSize, onPage, onSize }: { read: CredentialsRead | null; loadErr: string; page: number; pageSize: number; onPage: (p: number) => void; onSize: (s: number) => void }) {
  const h = read?.history;
  return (
    <Section id="credential-history" title="Credential history">
      <Panel>
        {loadErr && !read ? (
          <div className="errbox" role="alert">
            Could not load your credential history: {loadErr}. It reads again when a credential changes.
          </div>
        ) : !h ? (
          <p className="hint mm-pad">Loading…</p>
        ) : h.total === 0 ? (
          <p className="hint mm-pad">No credential of yours has been replaced.</p>
        ) : (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list" aria-label="Credential history" data-testid="credential-history">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">What changed</th>
                    <th scope="col">By</th>
                    <th scope="col">First use of the new one</th>
                  </tr>
                </thead>
                <tbody>
                  {h.rows.map((r) => (
                    <tr key={r.id}>
                      <td className="mm-c" data-l="When">
                        {whenOf(r.at)}
                      </td>
                      <td className="mm-c" data-l="What changed">
                        {WHAT[r.kind]}
                      </td>
                      <td className="mm-c" data-l="By">
                        {byLine(r.byName)}
                      </td>
                      <td className="mm-c" data-l="First use">
                        {firstUse(r)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager id="credential-history-pager" page={page} pageSize={pageSize} total={h.total} onPage={onPage} onSize={onSize} />
            <p className="hint mm-pad">Nothing can remove these lines.</p>
          </div>
        )}
      </Panel>
    </Section>
  );
}

/**
 * Raises the notices a signed-in person is owed, on every page (#1547): the console mounts it once, and it reads again each time the stream's `credentials` counter
 * moves. Renders nothing. The notices come with a page of the history, so the first page is asked for and only the notices are used.
 */
export function CredentialNotices({ api, on, rev }: { api: CredentialsApi | undefined; on: boolean; rev: number }) {
  const { data } = useCredentials(api, on, rev, 1, 25);
  useCredentialNotes(on && api ? data?.notices : undefined);
  return null;
}

/** The history of a signed-in person, which My reporters places below. Null for anyone else. */
export function useCredentialsPage(api: CredentialsApi | undefined, person: boolean, rev: number): { history: ReactNode } {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const { data, loadErr } = useCredentials(api, person, rev, page, pageSize);
  if (!person || !api) return { history: null };
  return {
    history: (
      <CredentialHistory
        read={data}
        loadErr={loadErr}
        page={page}
        pageSize={pageSize}
        onPage={setPage}
        onSize={(s) => {
          setPageSize(s);
          setPage(1);
        }}
      />
    ),
  };
}
