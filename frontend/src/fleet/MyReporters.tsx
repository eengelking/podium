// My reporters (#347, #415, SPEC 8.1, mockup/podium-my-reporters.html): a console page for a person signed in to respond.
// It mirrors Admin > Reporters for that person's own reporters, in the Admin page layout under the console's top bar, and
// is where they decide which of their reporters may see and message each other. Messaging joins one person's own
// reporters only; the server refuses anything else whatever this page sends. Text an orchestrator wrote (a reason, a
// message waiting for approval) is drawn as text nodes.
import { useCallback, useState } from "react";
import "./admin/admin.css";
import { Panel, Section } from "./admin/Page";
import { ago, StateBadge, Version } from "./admin/ReportersTab";
import { AnswerBack, LayoutSwitch, QuotedText, RightsBoard, RightsGrid, Segmented, SystemTag, useRightsLayout } from "./components/PeerRights";
import { PEER_LIMIT_FIELDS, PeerLimits, type PeerLimitAction, type PeerLimitField, type PeerLimitKey } from "./components/PeerLimits";
import { asksBack, LEVEL_LABEL, LEVELS, rightsModel, rightWords, withRight, type PeerDefaults, type PeerLevel, type PeerLimitsView, type PeerRequestView, type PeersRead, type RefusedRead, type RightsModel } from "./peers";
import type { BrainApi, BrainSwitchesApi, CredentialsApi, PeersApi } from "./respondApi";
import { useCredentialsPage } from "./CredentialHistory";
import { BrainAdminOff, BrainCell, BrainIntro, BrainReporters, MemoriesButton, MemoriesDialog, useBrainAccess, type BrainState, type BrainTab } from "./BrainSwitches";
import { DirectoryRules } from "./DirectoryRules";
import { ADMIN } from "./people";
import type { MyPeers } from "./useMyPeers";
import type { RefusedReporters } from "./useRefusedReporters";
import { WarnIcon } from "./admin/ReporterMessaging";
import { IconWarn } from "./components/Icons";
import type { RespondMe } from "./types";
import { Blank } from "./components/Blank";
import { reporterKind } from "./reporterUpdate";
import { harnessesOnMachine, harnessesToShow, turnOnTexts } from "./pluginOptions";
import { Tip } from "./components/Tip";
import { AdminReadingTag, RequestReadNotes, useRequestReads } from "./requestReads";

/** The part of a session this page reads: its harness and the machine it runs on. */
type SessionHarness = { harness?: string | null; machine?: { id: string } | null };

const ON_REQUEST = [
  { id: "ask", label: "Ask me" },
  { id: "allow", label: "Allow" },
  { id: "decline", label: "Decline" },
] as const;
const NEW_SEND = [
  { id: "ask", label: "With approval" },
  { id: "send", label: "Without approval" },
] as const;

// The owner's stricter limits (#436, SPEC 7.7, mockup/podium-my-reporters.html Defaults): the Admin's rows, with the
// owner's words. Each box shows the limit that applies and stops at the Admin's value.
type OwnerLimitKey = keyof PeerLimitsView;
const OWNER_LIMIT_FIELDS: readonly (PeerLimitField & { key: OwnerLimitKey })[] = [
  { key: "roundTrips", label: PEER_LIMIT_FIELDS.roundTrips.label, hint: "After this many exchanges in one conversation, the next message waits for you to approve it." },
  { key: "perMinute", label: PEER_LIMIT_FIELDS.perMinute.label, hint: "More than this is refused, and the sender is told to wait." },
  { key: "maxChars", label: PEER_LIMIT_FIELDS.maxChars.label, hint: "A longer message is refused, never cut, and the sender is told the limit." },
];
const LIMITS_HELP = "What applies to all your reporters, and the limits on your links. The Admin sets the most each limit can be on this server, and yours can only be lower.";

const num = (n: number) => n.toLocaleString("en-US");

/** What was typed, checked against 1 and the Admin's value (`max`): the whole sentence, or null. Nothing is saved on one. */
function ownerLimitCheck(_key: PeerLimitKey, text: string, max: number): string | null {
  const t = text.trim();
  const n = Number(t);
  const range = `Enter a whole number from 1 to ${num(max)}`;
  if (t === "") return `${range}. Nothing was saved.`;
  if (!Number.isInteger(n)) return `${t} is not a whole number. ${range}. Nothing was saved.`;
  if (n < 1) return `${num(n)} is below 1. ${range}, or pause the link under Who can message whom. Nothing was saved.`;
  if (n > max) return `${num(n)} is above the Admin's limit, ${num(max)}. ${range}. Nothing was saved.`;
  return null;
}

/** The line under a limit's name: whose value applies. The owner's own is kept when the Admin later goes below it. */
function ownerLimitState(own: number | undefined, admin: number): string {
  if (own === undefined) return `Uses the Admin's limit, ${num(admin)}.`;
  if (own < admin) return `Yours, stricter than the Admin's limit, ${num(admin)}.`;
  if (own === admin) return `Yours, the same as the Admin's limit, ${num(admin)}.`;
  return `The Admin's limit is now ${num(admin)}, lower than yours, ${num(own)}, so ${num(admin)} applies.`;
}

/** `notice` is the console's own message, such as a failed Remove in the rail (#446), shown at the top of the page as on the wall. */
/** `sessions` are the console's own, so a row can say which harness its machine runs (#857). */
/** `refused` is the person's reporters the server refuses for a token over plain HTTP (#684): read whether or not messaging is on. */
export function MyReportersPage(props: { me: RespondMe | null; peersOn: boolean; peers: MyPeers; api: PeersApi; brain?: BrainApi; switches?: BrainSwitchesApi; brainOn?: boolean; brainAccessRev?: number; credentials?: CredentialsApi; credentialsRev?: number; now: number; notice?: string | null; sessions?: ReadonlyArray<SessionHarness>; refused?: RefusedReporters }) {
  const { me, peers } = props;
  // The brain's switches (#1395): read for a signed-in person whether or not messaging is on, since the Brain column and the Memories window are the person's own.
  const brainOn = props.brainOn === true;
  const person0 = !!me?.signedIn && me.name?.toLowerCase() !== ADMIN.toLowerCase();
  const brainState = useBrainAccess(props.switches, person0, brainOn, props.brainAccessRev ?? 0);
  // The notices of a replaced credential and the person's history of them (#1434): read for a signed-in person whether or not messaging is on.
  const credentialsPage = useCredentialsPage(props.credentials, person0, props.credentialsRev ?? 0);
  const [memOpen, setMemOpen] = useState<{ key: string; el: HTMLElement | null; tab?: BrainTab } | null>(null);
  // Only a signed-in person has reporters of their own to be refused; the admin secret has none.
  const person = !!me?.signedIn && me.name?.toLowerCase() !== ADMIN.toLowerCase();
  const refusedRead = person ? (props.refused?.data ?? null) : null;
  const refusedRows = refusedRead && refusedRead.refused.length > 0 ? refusedRead : null;
  // An Admin's reads of these requests' words (#1389), above everything else, with messaging on or off.
  const reads = useRequestReads()?.records ?? [];
  let body: React.ReactNode;
  if (!props.peersOn || me?.enabled === false) {
    body = (
      <>
        <Blank title="Orchestrator messaging is off">An Admin turns it on in Admin &gt; Settings &gt; Feature flags. Until then there is nothing to set here.</Blank>
        {refusedRows && <RefusedOnly read={refusedRows} />}
        {person0 && props.switches && <BrainReporters state={brainState} adminOn={brainOn} onOpen={(key, el) => setMemOpen({ key, el })} onGo={(key, tab, el) => setMemOpen({ key, el, tab })} />}
      </>
    );
  } else if (!me) {
    body = <div className="hint">Loading…</div>;
  } else if (!me.signedIn) {
    body = (
      <Blank title="Sign in to see your reporters">
        Use Sign in at the top right, with your username and token.
      </Blank>
    );
  } else if (me.name?.toLowerCase() === ADMIN.toLowerCase()) {
    body = <Blank title="The admin secret has no reporters">Its sessions belong to no one, so nothing here applies to it. Sign out, then sign in with your own name and token.</Blank>;
  } else if (peers.loadError?.status === 403 && !peers.data) {
    body = <Blank title="Nothing to show">{capital(peers.loadError.text)}.</Blank>;
  } else if (!peers.data) {
    body = peers.loadError ? (
      <div className="errbox" role="alert">
        Could not load your reporters: {peers.loadError.text}. It tries again by itself every few seconds.
      </div>
    ) : (
      <div className="hint">Loading…</div>
    );
  } else if (!peers.data.reporters.length) {
    body = (
      <>
        <Blank title="No reporters yet">A machine shows here once it reports with your name and token. Set both in its podium-reporter options.</Blank>
        {refusedRows && <RefusedOnly read={refusedRows} />}
      </>
    );
  } else {
    body = <Owner data={peers.data} peers={peers} api={props.api} brain={props.brain} bs={props.switches ? brainState : null} brainOn={brainOn} onMemories={(key, el) => setMemOpen({ key, el })} onGo={(key, tab, el) => setMemOpen({ key, el, tab })} now={props.now + peers.skew} sessions={props.sessions ?? []} refused={refusedRows} />;
  }
  return (
    <main className="adminv" aria-label="My reporters">
      <div className="apage">
        <div className="apage-in">
          {props.notice && (
            <div className="callout notice" role="status">
              <div>{props.notice}</div>
            </div>
          )}
          <h1 className="vh">My reporters</h1>
          <RequestReadNotes records={reads} />
          {credentialsPage.notes}
          {person && props.switches && <BrainAdminOff data={brainState.data} />}
          {person && props.switches && <BrainIntro data={brainState.data} />}
          {person && props.refused?.loadError && (
            <div className="errbox" role="alert">
              Could not load the machines Podium refuses: {props.refused.loadError.text}. It tries again by itself every few seconds.
            </div>
          )}
          {body}
          {credentialsPage.history}
          {person && props.switches && memOpen && <MemoriesDialog reporterKey={memOpen.key} state={brainState} adminOn={brainOn} sessions={props.sessions ?? []} opener={memOpen.el} tab={memOpen.tab} onClose={() => setMemOpen(null)} />}
        </div>
      </div>
    </main>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Owner({ data, peers, api, brain, bs, brainOn, onMemories, onGo, now, sessions, refused }: { data: PeersRead; peers: MyPeers; api: PeersApi; brain?: BrainApi; bs: BrainState | null; brainOn: boolean; onMemories: (key: string, el: HTMLElement) => void; onGo: (key: string, tab: BrainTab, el: HTMLElement | null) => void; now: number; sessions: ReadonlyArray<SessionHarness>; refused: RefusedRead | null }) {
  const [err, setErr] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  // The requests an Admin is reading now (#1389), tagged on their boxes.
  const read = new Set((useRequestReads()?.records ?? []).filter((r) => r.live).map((r) => r.requestId));
  const [back, setBack] = useState<{ a: string; b: string; control: string } | null>(null);
  const [layout, setLayout] = useRightsLayout();
  const [boardOf, setBoardOf] = useState<string | null>(null);
  const model = rightsModel(data);
  const machine = (key: string) => data.reporters.find((r) => r.key === key)?.machine ?? key;

  const saved = useCallback((failed: string | null) => {
    setErr(failed ? `Could not save the change: ${failed}. Nothing changed. Try again.` : null);
    return failed === null;
  }, []);

  const setRight = async (a: string, b: string, level: PeerLevel, control: string) => {
    const before = model.level(a, b);
    const reverse = model.level(b, a);
    setBack(null);
    setSaid(`${machine(a)} to ${machine(b)}: ${LEVEL_LABEL[level]}.`);
    const ok = saved(await peers.change(() => api.setRight(a, b, level), (d) => withRight(d, a, b, level)));
    if (!ok) return;
    if (asksBack(before, level, reverse, a, b)) {
      setBack({ a, b, control });
      setSaid(`${machine(a)} to ${machine(b)}: ${LEVEL_LABEL[level]}. Can ${machine(b)} answer? Choose below.`);
    }
  };

  const answerBack = async (level: "ask" | "send" | null) => {
    if (!back) return;
    const { a, b, control } = back;
    setBack(null);
    if (level) {
      setSaid(`${machine(b)} to ${machine(a)}: ${LEVEL_LABEL[level]}.`);
      saved(await peers.change(() => api.setRight(b, a, level), (d) => withRight(d, b, a, level)));
    }
    document.getElementById(control)?.focus();
  };

  // An Admin's say to respond on one of the owner's reporters (#1251): the switch shows the change at once and the page puts it back if it is not saved.
  const setAdminRespond = async (key: string, allow: boolean) => {
    setBack(null);
    setSaid(`Admin may respond on ${machine(key)}: ${allow ? "On" : "Off"}.`);
    saved(await peers.change(() => api.setAdminRespond(key, allow), (d) => ({ ...d, reporters: d.reporters.map((r) => (r.key === key ? { ...r, adminRespond: allow } : r)) })));
  };

  const setDefaults = async (patch: Partial<Pick<PeerDefaults, "trust" | "onRequest" | "newSend">>, words: string) => {
    setBack(null);
    setSaid(words);
    saved(await peers.change(() => api.setDefaults(patch), (d) => ({ ...d, defaults: { ...d.defaults, ...patch } })));
  };

  // One of the owner's limits (#436): null uses the Admin's. The box keeps what was typed until the server has it, so a
  // refusal shows in the limit's own row (PeerLimits) and not in the page's error.
  const saveLimit = async (k: PeerLimitKey, value: number | null): Promise<string | null> => {
    const f = OWNER_LIMIT_FIELDS.find((x) => x.key === k)!;
    setBack(null);
    const failed = await peers.change(() => api.setDefaults({ limits: { [f.key]: value } }));
    if (!failed) setSaid(value === null ? `${f.label}: ${num(data.limits.server[f.key])}, the Admin's limit.` : `${f.label}: ${num(value)}, yours.`);
    return failed;
  };
  const limitState: Partial<Record<PeerLimitKey, string>> = {};
  const limitAction: Partial<Record<PeerLimitKey, PeerLimitAction>> = {};
  for (const f of OWNER_LIMIT_FIELDS) {
    const own = data.defaults.limits[f.key];
    limitState[f.key] = ownerLimitState(own, data.limits.server[f.key]);
    if (own !== undefined) {
      limitAction[f.key] = {
        label: "Use the Admin's limit",
        ariaLabel: `${f.label}: use the Admin's limit, ${num(data.limits.server[f.key])}`,
        onClick: () => void saveLimit(f.key, null).then(saved),
      };
    }
  }

  const answer = async (r: PeerRequestView, how: "allow" | "decline" | "deliver") => {
    setBusy(r.id);
    const failed = await peers.change(() => api.answer(r.id, how));
    setBusy(null);
    if (failed) setErr(`Could not answer: ${failed}. Nothing changed${/answered|closed/i.test(failed) ? "" : ". Try again"}.`);
    else {
      setErr(null);
      setSaid(how === "decline" ? "Declined." : how === "deliver" ? "Delivered." : "Allowed.");
    }
  };

  const tooOld = data.reporters.filter((r) => r.peers === null && reporterKind(r.reporterName) !== "opencode");
  const noMessaging = data.reporters.filter((r) => r.peers === null && reporterKind(r.reporterName) === "opencode");
  return (
    <>
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      <div className="vh" role="status" aria-live="polite">
        {said}
      </div>
      {data.requests.length > 0 && (
        <Section id="pm-req-h" title="Waiting for you" help={`${data.requests.length} ${data.requests.length === 1 ? "request" : "requests"}. Nothing changes until you answer. Each one also shows in your sessions on the machine it concerns, and answering in either place closes the other.`}>
          <Panel>
            <div className="pm-reqs">
              {data.requests.map((r) => (
                <Request key={r.id} r={r} model={model} now={now} busy={busy === r.id} adminReading={read.has(r.id)} onAnswer={(how) => void answer(r, how)} />
              ))}
            </div>
          </Panel>
        </Section>
      )}
      <Section id="pm-mine-h" title="Your reporters" help={bs ? "Every machine that reports with your name and token. Memories sets what each may do with the brain." : "Every machine that reports with your name and token."}>
        <Panel>
          <ReportersTable>
                {data.reporters.map((r) => {
                  return (
                    <tr key={r.key}>
                      <td className="mm-c" data-l="State">
                        <StateBadge r={r} serverTime={data.serverTime} serverStartedAt={data.serverStartedAt} />
                      </td>
                      <td className="name">
                        <span className="pm-name strong" title={r.machine}>
                          {r.machine}
                        </span>
                      </td>
                      <td className="mm-c" data-l="System">
                        <SystemTag os={r.os} />
                      </td>
                      <td className="mm-c" data-l="Messaging">
                        {r.peers === true ? (
                          <span className="badge ok">
                            <span className="dot running" aria-hidden="true" />
                            On
                          </span>
                        ) : (
                          <span className="badge off">
                            <span className="dot" aria-hidden="true" />
                            {r.peers === null ? (
                              "Reporter can't message: update it"
                            ) : (
                              <Tip className="tt" text={`${r.machine} has messaging off. Only that machine can turn it on. ${turnOnTexts(harnessesToShow(harnessesOnMachine(sessions, r.key)), "peers")}`}>
                                Off on the machine
                              </Tip>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="mm-c mm-br" data-l="Brain">
                        {bs ? <BrainCell r={bs.data?.reporters.find((x) => x.key === r.key)} adminOn={brainOn} onGo={onGo} /> : <span className="muted">Not shown</span>}
                      </td>
                      <td className="mm-c" data-l="Reporter version">
                        <Version r={r} />
                      </td>
                      <td className="mm-c mono muted nowrap" data-l="Last report">{ago(data.serverTime, r.lastSeenAt)}</td>
                      <td className="c mm-c" data-l="Admin may respond">
                        <div className="sw">
                          <button type="button" role="switch" aria-checked={r.adminRespond} aria-labelledby={`pm-adm-${r.key} pm-adm-s-${r.key}`} onClick={() => void setAdminRespond(r.key, !r.adminRespond)} />
                          <span id={`pm-adm-s-${r.key}`}>{r.adminRespond ? "On" : "Off"}</span>
                        </div>
                        <span id={`pm-adm-${r.key}`} hidden>
                          Admin may respond on {r.machine}:
                        </span>
                      </td>
                      <td className="n mono mm-c" data-l="Live orchestrators">{r.live.length}</td>
                      <td className="n">
                        {bs && <MemoriesButton machine={r.machine} onOpen={(el) => onMemories(r.key, el)} />}
                      </td>
                    </tr>
                  );
                })}
                {refused && <RefusedRows read={refused} />}
          </ReportersTable>
          <div className="pm-note">
            <p className="hint">Admin may respond: an Admin can send to your sessions on that machine and answer what they ask, as you can. Off by default. Reading, pausing and removing stay an Admin's, and you are told of each.</p>
            {refused && <p className="hint">{revokedNote(refused)}</p>}
          </div>
          {refused && <RefusedHelp read={refused} />}
          {tooOld.length + noMessaging.length > 0 && (
            <div className="pm-note">
              {noMessaging.map((r) => (
                <p key={r.key} className="hint">
                  {r.machine}'s OpenCode reporter has not said whether messaging is on. Update it on that machine; messaging is switched on there with PODIUM_PEERS=true.
                </p>
              ))}
              {tooOld.map((r) => (
                <p key={r.key} className="hint">
                  {r.machine}'s reporter is too old to message. Update podium-reporter on that machine: in Claude Code there, run <span className="mono">/plugin</span>, pick podium-reporter on the Installed tab and choose Update now.
                </p>
              ))}
            </div>
          )}
          <div className="apager">
            <span className="hint" role="status">
              Showing 1 to {data.reporters.length + (refused?.refused.length ?? 0)} of {data.reporters.length + (refused?.refused.length ?? 0)}
            </span>
          </div>
        </Panel>
      </Section>
      {brain && <DirectoryRules api={brain} reporters={data.reporters.map((r) => ({ key: r.key, machine: r.machine }))} />}
      <Section id="pm-def-h" title="Defaults" help={LIMITS_HELP}>
        <Panel>
          <div className="pm-defs">
          <div className="srow">
            <div className="setname">
              <b id="pm-trust-n">Trust my own reporters</b>
              <p className="hint ink2">Every reporter of yours can send to every other one, and messages are delivered without approval. A reporter you add later is included. Off by default.</p>
            </div>
            <div className="sw">
              <button type="button" role="switch" aria-checked={data.defaults.trust} aria-labelledby="pm-trust-n pm-trust-s" onClick={() => void setDefaults({ trust: !data.defaults.trust }, `Trust my own reporters: ${data.defaults.trust ? "Off" : "On"}.`)} />
              <span id="pm-trust-s">{data.defaults.trust ? "On" : "Off"}</span>
            </div>
          </div>
          <div className="srow">
            <div className="setname">
              <b id="pm-ask-n">When an orchestrator asks for access</b>
              <p className="hint ink2">One of your orchestrators can ask to see or send to another of your reporters. A change an Admin proposes always waits for you, whatever this says.</p>
            </div>
            <Segmented labelledBy="pm-ask-n" options={ON_REQUEST} value={data.defaults.onRequest} onChange={(v) => void setDefaults({ onRequest: v }, `When an orchestrator asks for access: ${ON_REQUEST.find((o) => o.id === v)!.label}.`)} />
          </div>
          <div className="srow">
            <div className="setname">
              <b id="pm-new-n">A new right to send starts as</b>
              <p className="hint ink2">You can change it for each pair below.</p>
            </div>
            <Segmented labelledBy="pm-new-n" options={NEW_SEND} value={data.defaults.newSend} onChange={(v) => void setDefaults({ newSend: v }, `A new right to send starts as: ${NEW_SEND.find((o) => o.id === v)!.label}.`)} />
          </div>
          <PeerLimits
            idPrefix="pm-lim"
            fields={OWNER_LIMIT_FIELDS}
            values={data.limits.effective}
            max={data.limits.server}
            state={limitState}
            action={limitAction}
            check={ownerLimitCheck}
            toValue={(k, n) => (n === data.limits.server[k as OwnerLimitKey] ? null : n)}
            stored={data.defaults.limits}
            onSave={saveLimit}
          />
          </div>
        </Panel>
      </Section>
      <section className="asec" aria-labelledby="pm-rights-h">
        <div className="asec-h">
          <div>
            <h2 id="pm-rights-h">Who can message whom</h2>
            <p className="hint">Messages go from orchestrator to orchestrator, never to an agent they launched. An orchestrator receives one when its turn has ended.</p>
          </div>
          <LayoutSwitch
            layout={layout}
            onLayout={(l) => {
              setBack(null);
              setLayout(l);
            }}
          />
        </div>
        <Panel>
          {data.defaults.trust && (
            <div className="warnbar" role="status">
              <svg className="wicon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 2l6.5 11.5h-13z" />
                <path d="M8 6.5v3M8 11.6v.1" />
              </svg>
              <div className="tx">
                <b>Trust my own reporters is on.</b> Every reporter below can send to every other one, so these choices are locked. Turn it off under Defaults to set them one by one.
              </div>
            </div>
          )}
          {layout === "grid" ? (
            <RightsGrid model={model} waitingFor="you" onSet={(a, b, l, c) => void setRight(a, b, l, c)} />
          ) : (
            <RightsBoard
              model={model}
              waitingFor="you"
              of={boardOf}
              onOf={(k) => {
                setBack(null);
                setBoardOf(k);
              }}
              onSet={(a, b, l, c) => void setRight(a, b, l, c)}
            />
          )}
          {back && <AnswerBack a={machine(back.a)} b={machine(back.b)} onAnswer={(l) => void answerBack(l)} />}
          <div className="pm-note">
            <p className="hint">
              {layout === "grid"
                ? "Read a row as: this reporter's orchestrators can do this to the column's. Can see lists their orchestrators with project, system and status. Can send includes Can see."
                : "Drag a card to another column, or use its Move to list. The line at the bottom of a card is what that reporter can do back."}
            </p>
          </div>
        </Panel>
      </section>
    </>
  );
}

/** The head and frame of the table of the person's reporters, live and refused. */
function ReportersTable({ children }: { children: React.ReactNode }) {
  return (
    // A scrolling region takes focus so the keyboard can scroll it (accessibility.html).
    <div className="mm-tbox">
      <div className="tw2 scroll" tabIndex={0} role="region" aria-label="Table of your reporters" /* NOSONAR S6845: a focusable scroll region, by design */>
      <table className="ptab mm-list mm-namefirst">
        <thead>
          <tr>
            <th>State</th>
            <th>Machine</th>
            <th>System</th>
            <th>Messaging</th>
            <th>Brain</th>
            <th>Reporter version</th>
            <th>Last report</th>
            <th className="c" id="pm-adm-h">
              Admin may respond
            </th>
            <th className="n">Live orchestrators</th>
            <th>
              <span className="vh">Memories</span>
            </th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
    </div>
  );
}

/** What the server calls a refused machine: the name it heard from that address, or the address. */
const refusedName = (r: RefusedRead["refused"][number]) => r.machineName ?? r.source;

/** The reporters the server refuses, as rows beside the live ones (#684, mockup/podium-my-reporters-brain.html, "Revoked"). Their words are text nodes. */
function RefusedRows({ read }: { read: RefusedRead }) {
  return (
    <>
      {read.refused.map((r) => {
        const name = refusedName(r);
        return (
          <tr key={r.source}>
            <td className="mm-c" data-l="State">
              <span className="badge bad">
                <IconWarn />
                Revoked
              </span>
            </td>
            <td className="name">
              <span className={r.machineName === null ? "pm-name strong mono" : "pm-name strong"} title={`${name}, from ${r.source}`}>
                {name}
              </span>
            </td>
            <td className="muted mm-c" data-l="System">Unknown</td>
            <td className="mm-c" data-l="Messaging">
              <span className="badge bad">
                <IconWarn />
                <Tip className="tt" text="Nothing is sent or received. None of its sessions is listed for others to send to. Your links and rights for it are kept. Connect it again: see how in To connect this machine again, below the table.">
                  Stopped
                </Tip>
              </span>
            </td>
            <td className="mm-c mm-br" data-l="Brain">
              <span className="badge bad">
                <IconWarn />
                <Tip className="tt" text="This machine signs in with a token over plain HTTP, which Podium refuses from 1.8, so it cannot use the brain. Connect it again first.">
                  Refused
                </Tip>
              </span>
            </td>
            <td className="muted mm-c" data-l="Reporter version">Unknown</td>
            <td className="mm-c mono muted nowrap" data-l="Last report" title={`Refused ${num(r.count)} ${r.count === 1 ? "time" : "times"} since ${ago(read.serverTime, r.firstAt)}`}>
              Refused {ago(read.serverTime, r.lastAt)}
            </td>
            <td className="c mm-c" data-l="Admin may respond">
              <div className="sw">
                <button type="button" role="switch" aria-checked="false" aria-label={`Admin may respond on ${name}`} disabled />
                <span>Off</span>
              </div>
            </td>
            <td className="n mono mm-c" data-l="Live orchestrators">0</td>
            <td />
          </tr>
        );
      })}
    </>
  );
}

/** One sentence for the table's note: which machines are revoked and what that does to the Admin switch. */
function revokedNote(read: RefusedRead): string {
  const names = read.refused.map(refusedName);
  const many = names.length > 1;
  const list = many ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0]!;
  return `${list} ${many ? "are" : "is"} revoked, so nothing is sent or received on ${many ? "their" : "its"} links.`;
}

/** What connects a revoked machine again, and how long it stays listed. */
function RefusedHelp({ read }: { read: RefusedRead }) {
  const many = read.refused.length > 1;
  const title = many ? "To connect these machines again" : "To connect this machine again";
  return (
    <>
      <div className="callout" role="group" aria-label={title}>
        <WarnIcon />
        <h3>{title}</h3>
        <ol>
          <li>
            <b>Update the podium-reporter.</b> In the agent harness, in Claude Code run <span className="mono">/plugin</span>, pick podium-reporter on the Installed tab and choose Update now. In OpenCode run <span className="mono">opencode plugin update</span>, then <span className="mono">opencode service restart</span>; if you installed the zip, unzip the newer one over the same folder, then restart the service.
          </li>
          <li>
            <b>Install a reporter configuration file.</b> Save the file in <span className="mono">~/.podium/</span> on that machine and ensure its permissions are set to only allow you to read it. If you're unsure where your configuration file is, please ask your Administrator for the file or request a new one.
          </li>
          <li>
            <b>Start a new agent harness session.</b> A session already running does not pick the file up. The podium-reporter needs Node.js on the machine's PATH.
          </li>
        </ol>
        <p>If any instructions are unclear, ask your Administrator or read the User Guide in the Podium documentation.</p>
      </div>
      <div className="pm-note">
        <p className="hint">
          A machine Podium refuses stays listed until it connects with a certificate, and for {read.retainDays} days after its last refusal.
        </p>
      </div>
    </>
  );
}

/** The refused reporters on their own, when the rest of the page has nothing to show: messaging off, or no live reporter yet. */
function RefusedOnly({ read }: { read: RefusedRead }) {
  return (
    <Section id="pm-mine-h" title="Your reporters" help="Every machine that reports with your name and token. A machine Podium refuses stays listed.">
      <Panel>
        <ReportersTable>
          <RefusedRows read={read} />
        </ReportersTable>
        <div className="pm-note">
          <p className="hint">{revokedNote(read)}</p>
        </div>
        <RefusedHelp read={read} />
        <div className="apager">
          <span className="hint" role="status">
            Showing 1 to {read.refused.length} of {read.refused.length}
          </span>
        </div>
      </Panel>
    </Section>
  );
}

/** One open request as a consent box: who asked, what changes, and a button per answer. */
function Request({ r, model, now, busy, adminReading, onAnswer }: { r: PeerRequestView; model: RightsModel; now: number; busy: boolean; adminReading: boolean; onAnswer: (how: "allow" | "decline" | "deliver") => void }) {
  const when = ago(now, r.at);
  let lead: React.ReactNode;
  let hint: React.ReactNode;
  let yes: { how: "allow" | "deliver"; label: string };
  if (r.kind === "message" && r.fromPerson) {
    // A person using Chat, not a reporter: no Grid cell, and Allow opens a link for them (#1034).
    const person = r.from.name ?? "A person";
    lead = (
      <>
        <b>{person}</b> (a person using Chat) wants to send <b>{r.to.name ?? "an orchestrator"}</b> a message.
      </>
    );
    hint = `Sent ${when}. Allow opens a link to this reporter, ${r.to.machine}, not only to ${r.to.name ?? "this agent"}: ${person} can then message every orchestrator on it, including ones started later, until you pause or remove the link. Decline delivers nothing.`;
    yes = { how: "deliver", label: "Allow" };
  } else if (r.kind === "message") {
    lead = (
      <>
        A message from <b>{r.from.name ?? "an orchestrator"}</b> on <b>{r.from.machine}</b> to <b>{r.to.name ?? "an orchestrator"}</b> on <b>{r.to.machine}</b> waits for your approval.
      </>
    );
    hint = `Sent ${when}. It is delivered when you approve it and the receiving orchestrator's turn has ended.`;
    yes = { how: "deliver", label: "Deliver" };
  } else if (r.kind === "access") {
    const level = r.level ?? "see";
    lead = (
      <>
        <b>{r.by}</b> on <b>{r.from.machine}</b> asks to {level === "see" ? "see" : "send to"} <b>{r.to.machine}</b>.
      </>
    );
    // Allowing never lowers a right (the server keeps the higher level), so a pair that already has as much is unchanged.
    const today = model.level(r.fromKey, r.toKey);
    let gives = `Allowing it gives ${LEVEL_LABEL[level]}.`;
    if (LEVELS.indexOf(today) >= LEVELS.indexOf(level)) {
      const [tw, ttail] = rightWords(today, true);
      gives = `Allowing it changes nothing: today ${r.from.machine} ${tw} ${r.to.machine}${ttail}.`;
    }
    hint = `Asked ${when}. ${gives}${r.reason ? " Its reason, in its own words:" : ""}`;
    yes = { how: "allow", label: "Allow" };
  } else {
    const level = r.level ?? "see";
    const [w, tail] = rightWords(level);
    // By key, not machine name: two of the person's machines can share a name.
    const [tw, ttail] = rightWords(model.level(r.fromKey, r.toKey), true);
    lead = (
      <>
        An Admin proposes that <b>{r.from.machine}</b> {w} <b>{r.to.machine}</b>
        {tail}.
      </>
    );
    hint = `Proposed ${when}. Today ${r.from.machine} ${tw} ${r.to.machine}${ttail}.`;
    yes = { how: "allow", label: "Accept change" };
  }
  const quote = r.kind === "message" ? r.text : r.kind === "access" ? r.reason : null;
  let label = "A change an Admin proposes";
  if (r.kind === "message") label = r.fromPerson ? "A person's message waiting for approval" : "A message waiting for approval";
  else if (r.kind === "access") label = "A request for access";
  return (
    <div className="confirm" role="group" aria-label={label}>
      <div className="q">
        <span>
          {lead}
          {adminReading && (
            <>
              {" "}
              <AdminReadingTag />
            </>
          )}
        </span>
        <span className="hint">{hint}</span>
        {quote && <QuotedText text={quote} label={`${label}: its words`} />}
      </div>
      <button type="button" className="btn sm" disabled={busy} onClick={() => onAnswer("decline")}>
        Decline
      </button>
      <button type="button" className="btn sm" disabled={busy} onClick={() => onAnswer(yes.how)}>
        {yes.label}
      </button>
    </div>
  );
}
