import { useState } from "react";
import { AdminError, type AdminApi } from "./adminApi";
import { Panel, Section, SwitchRow } from "./Page";
import { failText, useList } from "./useList";
import { plainHttpCaution } from "./plainHttpCaution";
import { PEER_FLAG, WarnIcon } from "./ReporterMessaging";
import { ADMIN_LIMIT_FIELDS, PEER_LIMIT_RANGES, PeerLimits, stillApplies, type PeerLimitField, type PeerLimitKey } from "../components/PeerLimits";
import { BrainConfirm } from "./BrainConfirm";
import { RecordingLimits, RecordingsTable, RecordingWarning, type RecordingState } from "./RecordingAdmin";

/** The id of the session recording feature flag (#353). */
const RECORDING_FLAG = "session-recording";
const OUTPUT_FLAG = "activity-output";
const BACKGROUND_FLAG = "background-output";
/** The brain flag (#1403) asks before it changes: it starts or stops every agent call and sync. */
const BRAIN_FLAG = "brain";

/** The warning under the Bash output flag (#431, mockup/podium-feed-expand-admin.html): what output holds, and who can read it. Shown while the switch is on. */
function OutputWarning() {
  return (
    <div className="warnbar" role="note">
      <WarnIcon />
      <span className="tx">
        Output holds whatever a command printed: file contents, environment dumps and tokens the redactor does not know. Podium hides the secrets it recognizes, but it cannot promise to catch all of them. Anyone who can open the Activity panel of a session can read its output while the panel is open.
      </span>
    </div>
  );
}

/** The one Chat limit this page sets (#1495): how long a channel keeps its messages. The server's range is the same whole numbers as a conversation's. */
const CHAT_RETAIN: PeerLimitField = {
  key: "retainDays",
  label: "Keep chat messages, in days",
  hint: "A message in General, a public channel, My group or a group channel is deleted this long after it was sent. The default is 90 days. A group channel's lines about its members are never removed, and an archived channel is never removed by this.",
};
const chatRetainCheck = (_key: PeerLimitKey, text: string, _max: number, saved: number | undefined): string | null => {
  const { min, max } = PEER_LIMIT_RANGES.retainDays;
  const n = text.trim() === "" ? Number.NaN : Number(text.trim());
  return Number.isInteger(n) && n >= min && n <= max ? null : `Keep chat messages must be a whole number from ${min} to ${max}. ${stillApplies(saved)}`;
};

interface NoticeRow {
  id: string;
  name: string;
  description: string;
  on: boolean;
}
interface Settings {
  /** Server-wide feature flags (#118); the same row shape as a notice. */
  features: NoticeRow[];
  notices: NoticeRow[];
  showBackgroundSessions: boolean;
  cardTitleMachine?: boolean;
  /** Issue #167: remove reporters not heard from for this many days. Off by default. */
  forgetReporters?: { enabled: boolean; days: number };
  /** Orchestrator messaging's limits (#347, #416). */
  peerMessaging?: Record<PeerLimitKey, number>;
  /** Chat's limits (#1034, #1495); absent from a server that predates them. Only `retainDays` has a box here. */
  chat?: { retainDays: number };
  /** Session recording's limits and totals (#353); absent from a server that predates it. */
  recording?: RecordingState;
}

/**
 * Server settings: the feature flags (#118), one switch per informational wall notice and whether background sessions
 * show on the wall (#114). The model prices have their own page (#143).
 */
export function SettingsTab({ api, onLocked }: { api: AdminApi; onLocked: () => void }) {
  const list = useList<Settings>(api, "/settings", onLocked);
  const [err, setErr] = useState("");
  const [askBrain, setAskBrain] = useState(false);
  const put = async (body: object) => {
    setErr("");
    try {
      await api("PUT", "/settings", body);
      list.reload();
    } catch (e) {
      if (e instanceof AdminError && e.status === 401) onLocked();
      else setErr(failText(e));
    }
  };
  const data = list.data;
  // The limits show only while the flag is on; the server refuses a bad one in the same words this checks with.
  const peersOn = data?.features?.some((f) => f.id === PEER_FLAG && f.on) ?? false;
  const brainOn = data?.features?.some((f) => f.id === BRAIN_FLAG && f.on) ?? false;
  const recordingOn = data?.features?.some((f) => f.id === RECORDING_FLAG && f.on) ?? false;
  const saveLimit = async (key: PeerLimitKey, value: number | null): Promise<string | null> => {
    try {
      await api("PUT", "/settings", { peerMessaging: { [key]: value } });
      list.reload();
      return null;
    } catch (e) {
      if (e instanceof AdminError && e.status === 401) {
        onLocked();
        return null;
      }
      return failText(e);
    }
  };
  const saveChatRetain = async (_key: PeerLimitKey, value: number | null): Promise<string | null> => {
    try {
      await api("PUT", "/settings", { chat: { retainDays: value } });
      list.reload();
      return null;
    } catch (e) {
      if (e instanceof AdminError && e.status === 401) {
        onLocked();
        return null;
      }
      return failText(e);
    }
  };
  const row = (id: string, name: string, description: string, on: boolean | undefined, flip: () => void, tag?: string) => (
    <SwitchRow key={id} id={`set-${id}`} name={name} tag={tag} description={description} on={on} onFlip={flip} />
  );
  return (
    <>
      {askBrain && (
        <BrainConfirm
          on={brainOn}
          onYes={() => {
            setAskBrain(false);
            void put({ features: { [BRAIN_FLAG]: !brainOn } });
          }}
          onClose={() => setAskBrain(false)}
        />
      )}
      <Section id="admin-features-h" title="Feature flags" help="Turn a feature off for everyone on this server. A flag that is off hides the feature in the console and stops its data. New features that can be switched off appear here.">
        <Panel>
          {data
            ? (data.features ?? []).flatMap((f) => [
                row(`feature-${f.id}`, f.name, f.id === "respond" ? `${f.description} ${plainHttpCaution()}`.trim() : f.id === RECORDING_FLAG && data.recording?.authOn === false ? `${f.description} This server has no sign-in, so nothing can be recorded.` : f.description, f.on, () => (f.id === BRAIN_FLAG ? setAskBrain(true) : put({ features: { [f.id]: !f.on } })), f.id),
                ...(f.id === RECORDING_FLAG && f.on ? [<RecordingWarning key={`${f.id}-warn`} />] : []),
                ...((f.id === OUTPUT_FLAG || f.id === BACKGROUND_FLAG) && f.on ? [<OutputWarning key={`${f.id}-warn`} />] : []),
              ])
            : row("feature-loading", "Feature flags", "", undefined, () => {})}
        </Panel>
      </Section>
      {recordingOn && data?.recording && (
        <>
          <RecordingLimits api={api} state={data.recording} onSaved={list.reload} onLocked={onLocked} />
          <RecordingsTable api={api} onLocked={onLocked} now={Date.now()} />
        </>
      )}
      {peersOn && data?.peerMessaging && (
        <Section id="admin-peer-h" title="Orchestrator messaging" help="Limits for every link on this server. A person can be stricter on their own links in My reporters, not looser.">
          <Panel>
            <PeerLimits idPrefix="lim" fields={ADMIN_LIMIT_FIELDS} values={data.peerMessaging} onSave={saveLimit} />
          </Panel>
        </Section>
      )}
      {peersOn && data?.chat && (
        <Section id="admin-chat-h" title="Chat" help="How long Chat keeps what people and agents write. Chat shows this number to everyone, and it changes there as soon as it is saved here.">
          <Panel>
            <PeerLimits idPrefix="chat" fields={[CHAT_RETAIN]} values={{ retainDays: data.chat.retainDays }} check={chatRetainCheck} onSave={saveChatRetain} />
          </Panel>
        </Section>
      )}
      <Section id="admin-notices-h" title="Wall notices" help="Notices show in the lower-right corner. Closing one there turns it off here, for everyone.">
        <Panel>
          {data
            ? data.notices.map((n) => row(`notice-${n.id}`, n.name, n.description, n.on, () => put({ notices: { [n.id]: !n.on } })))
            : row("notice-loading", "Notices", "", undefined, () => {})}
        </Panel>
      </Section>
      <Section id="admin-wall-h" title="The wall">
        <Panel>
          {row(
            "background",
            "Show background sessions on the wall",
            "Sessions nobody is attached to are set aside after a minute. Turn this on to keep them in view. Off by default.",
            data?.showBackgroundSessions,
            () => data && put({ showBackgroundSessions: !data.showBackgroundSessions }),
          )}
          {row(
            "card-title-machine",
            "Title cards with the machine",
            "Titles each card with the machine and the session, such as Silverbolt | Foobar, so cards from several machines are told apart. A session whose machine is not known keeps its own name. Off by default.",
            data ? (data.cardTitleMachine ?? false) : undefined,
            () => data && put({ cardTitleMachine: !(data.cardTitleMachine ?? false) }),
          )}
        </Panel>
      </Section>
      <Section id="admin-forget-h" title="Reporters">
        <Panel>
          {row(
            "forget-reporters",
            "Forget old reporters",
            "Remove a reporter from Admin > Reporters once the server has not heard from it for the number of days below. It is checked every hour, and each removal is written to the Admin log. Sessions are not touched, and a reporter comes back if it reports again. Off by default.",
            data ? (data.forgetReporters?.enabled ?? false) : undefined,
            () => data && put({ forgetReporters: { enabled: !(data.forgetReporters?.enabled ?? false) } }),
          )}
          <ForgetDays days={data?.forgetReporters?.days ?? 30} disabled={!data} onSave={(days) => put({ forgetReporters: { days } })} />
        </Panel>
      </Section>
      {(err || list.error) && (
        <div className="errbox" role="alert">
          {err || `Could not load the settings (${list.error}).`}
        </div>
      )}
    </>
  );
}

/** The number of days for "Forget old reporters": saved when the box loses focus, and only if it is a whole number from 1 to 3650. */
function ForgetDays(props: { days: number; disabled: boolean; onSave: (days: number) => void }) {
  const [text, setText] = useState(String(props.days));
  const [msg, setMsg] = useState("");
  // Reset during render when the saved value changes, so a mount does not overwrite an edit.
  const [shownFor, setShownFor] = useState(props.days);
  if (shownFor !== props.days) {
    setShownFor(props.days);
    setText(String(props.days));
  }
  const commit = () => {
    const n = Number(text);
    if (text.trim() === "" || !Number.isInteger(n) || n < 1 || n > 3650) return setMsg("Enter a whole number of days from 1 to 3650.");
    setMsg("");
    if (n !== props.days) props.onSave(n);
  };
  return (
    <div className="srow">
      <div className="setname">
        <label htmlFor="forget-days">
          <b>Days</b>
        </label>
        <p className="hint ink2">How long a reporter can be silent before it is forgotten.</p>
        {msg && (
          <p className="err" role="alert">
            {msg}
          </p>
        )}
      </div>
      <input className="field mono daysbox" id="forget-days" type="number" min={1} max={3650} step={1} value={text} disabled={props.disabled} onChange={(e) => setText(e.target.value)} onBlur={commit} />
    </div>
  );
}
