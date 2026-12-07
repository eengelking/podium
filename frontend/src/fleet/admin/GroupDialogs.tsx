// The dialogs of Admin > Groups (#1390): a group's people, who can be added and removed, and the question before a group is deleted.
import { useRef, useState, type FormEvent } from "react";
import { Modal } from "../components/Modal";
import { AdminError, deleteStep, type AdminApi, type ArchivedChannelRow, type DeleteStep, type GroupSummary, type MemberList, type PersonPick } from "./adminApi";
import { deleteWords, groupsWord, peopleWord, plural } from "./groupWords";
import { Finder, ListDialog, useDialogList, useLastPage } from "./ListDialog";
import { ChangeLines, RemoveButton, useMembership } from "./membership";
import { NameCell } from "./NameCell";
import { SearchPick } from "./SearchPick";
import { SortTh } from "./SortTh";
import { failText, lockOn401, useList } from "./useList";

export function GroupPeopleDialog(props: {
  api: AdminApi;
  group: { id: number; name: string; builtIn: boolean };
  onClose: () => void;
  onLocked: () => void;
  onRemovedSelf: () => void;
  onChanged: () => void;
}) {
  const { api, onLocked, group } = props;
  const list = useDialogList("name");
  const members = useList<MemberList>(api, `/groups/${group.id}/members${list.params()}`, onLocked);
  useLastPage(list, members.data);
  const input = useRef<HTMLInputElement>(null);
  const closeList = useRef<(() => boolean) | null>(null);
  const m = useMembership({
    api,
    onLocked,
    onRemovedSelf: props.onRemovedSelf,
    onChanged: () => {
      members.reload();
      props.onChanged();
    },
    back: input,
    named: (c) => c.person.name,
  });
  const data = members.data;
  const title = (
    <>
      People in <bdi>{group.name}</bdi>
    </>
  );
  const failed = members.error && (
    <div className="err" role="alert">
      Could not load its people ({members.error}). Close this and open it again.
    </div>
  );
  if (!data && members.error) {
    return (
      <ListDialog title={title} onClose={props.onClose} bare>
        {failed}
      </ListDialog>
    );
  }
  const count = data?.group.memberCount;
  const active = data?.group.activeCount ?? 0;
  const none = count === 0;
  const rows = data?.rows ?? [];
  let sub: string | undefined;
  if (count !== undefined) sub = none ? "No one in it" : peopleWord(count);
  return (
    <ListDialog
      title={title}
      sub={sub}
      onClose={props.onClose}
      onEscape={() => {
        if (closeList.current?.()) return true;
        if (!m.ask) return false;
        m.cancel();
        return true;
      }}
      bare={none}
      note={m.note || "Each change is saved as you make it."}
      pager={data && rows.length > 0 ? { total: data.total, page: data.page, pageSize: data.pageSize, onPage: list.setPage, onSize: list.onSize } : null}
      top={
        data && (
          <>
            {group.builtIn && (
              <div className="pm-note">
                <p className="hint">{active ? `${peopleWord(active)} here can open Admin with their own token. The admin secret also opens it.` : "No one here can open Admin with their own token. The admin secret still opens it."}</p>
              </div>
            )}
            <div className="tool">
              <SearchPick<PersonPick>
                api={api}
                id="dlg-person"
                label="Add a person"
                one="person"
                many="people"
                path="/people/pick"
                params={{ group: group.id }}
                inputRef={input}
                escapeRef={closeList}
                onError={(e) => lockOn401(e, onLocked)}
                option={(p) => ({ key: p.id, name: p.name, sub: groupsWord(p.groupCount), off: p.has ? "Already in it" : p.revoked ? "Token revoked" : "" })}
                // Whether they have one other group matters only to a removal, so an addition does not need it.
                onPick={(p) => m.choose({ add: true, person: { id: p.id, name: p.name, groupCount: p.groupCount, soleOtherGroup: null }, group })}
              />
            </div>
            <ChangeLines m={m} />
            {!none && <Finder label="Search people in this group" placeholder="Part of a name" list={list} />}
          </>
        )
      }
    >
      {failed}
      {!data && !members.error && <div className="empty">Loading…</div>}
      {data &&
        (none ? (
          <div className="empty">No one yet. Search above to add a person.</div>
        ) : rows.length === 0 ? (
          <div className="empty">No one here matches “{list.q}”. Clear the search to see them all.</div>
        ) : (
          <table className="ptab sg-fixed sg-dlgt" aria-label={`People in ${group.name}`}>
            <colgroup>
              <col />
              <col className="sg-c-state" />
              <col className="sg-c-rm" />
            </colgroup>
            <thead>
              <tr>
                <SortTh label="Person" k="name" by={list.by} onSort={list.onSort} />
                <SortTh label="Token" k="token" by={list.by} onSort={list.onSort} />
                <th scope="col">
                  <span className="vh">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const revoked = p.revokedAt !== null;
                return (
                  <tr key={p.id} className={revoked ? "revoked" : undefined}>
                    <td className="pcell">
                      <NameCell name={p.name} admin={p.inAdministrators && !revoked} />
                    </td>
                    <td>
                      {revoked ? (
                        <span className="badge off">
                          <span className="dot" aria-hidden="true" />
                          revoked
                        </span>
                      ) : (
                        <span className="badge ok">
                          <span className="dot running" aria-hidden="true" />
                          active
                        </span>
                      )}
                    </td>
                    <td>{!revoked && <RemoveButton label={`Remove ${p.name} from ${group.name}`} admins={group.builtIn} onClick={() => m.choose({ add: false, person: p, group })} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ))}
    </ListDialog>
  );
}

export function DeleteGroupDialog(props: { api: AdminApi; group: { id: number; name: string }; onClose: () => void; onDeleted: () => void; onLocked: () => void }) {
  const { api, group, onLocked } = props;
  const summary = useList<GroupSummary>(api, `/groups/${group.id}`, onLocked);
  const [err, setErr] = useState("");
  const s = summary.data;
  const said = s ? deleteWords(s.memberCount, s.onlyGroupCount) : null;
  const remove = async () => {
    setErr("");
    try {
      await api("DELETE", `/groups/${group.id}`);
      props.onDeleted();
    } catch (e) {
      if (lockOn401(e, onLocked)) return;
      const status = e instanceof AdminError ? e.status : 500;
      setErr(status < 500 ? failText(e) : `Could not delete ${group.name} (HTTP ${status}). Nothing was changed.`);
    }
  };
  return (
    <Modal
      titleId="deleteGroupTitle"
      title={
        <>
          Delete the group <bdi>{group.name}</bdi>?
        </>
      }
      onClose={props.onClose}
      className="sm sg-adm"
    >
      <div className="sbody">
        {!s && !summary.error && <div className="empty">Loading…</div>}
        {said && <p>{said.words}</p>}
        {s && s.memberCount > 0 && <p className="hint">{`${said!.after} Each removal is recorded in the Admin log.`.trim()}</p>}
        {s?.hasChannel && <p className="hint">Its channel is archived with it, and keeps its messages. An Admin can unarchive it from Archived channels.</p>}
        {summary.error && (
          <div className="err" role="alert">
            Could not load the group ({summary.error}). Close this and open it again.
          </div>
        )}
        {err && (
          <div className="err" role="alert">
            {err}
          </div>
        )}
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button type="button" className="btn bad" disabled={!s} onClick={() => void remove()}>
          Delete group
        </button>
      </div>
    </Modal>
  );
}

/** The format a group name follows, as the Create group form states it. */
const GROUP_NAME_FORMAT = "Lowercase letters, digits and hyphens, 1 to 40 characters, starting with a letter or digit. Capital letters change to lowercase as you type. general and group are reserved.";

export function RenameGroupDialog(props: { api: AdminApi; group: { id: number; name: string }; onClose: () => void; onRenamed: () => void; onLocked: () => void }) {
  const { api, group, onLocked } = props;
  const [name, setName] = useState(group.name);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // The name field takes the focus when the dialog opens, through the Modal and not autoFocus, which Sonar flags (S9379).
  const field = useRef<HTMLInputElement>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const next = name.trim();
    if (!next) return setErr("Enter a group name.");
    if (next === group.name.toLowerCase()) return props.onClose();
    setErr("");
    setBusy(true);
    try {
      await api("PUT", `/groups/${group.id}`, { name: next });
      props.onRenamed();
    } catch (e2) {
      setBusy(false);
      if (lockOn401(e2, onLocked)) return;
      const status = e2 instanceof AdminError ? e2.status : 500;
      // The server's reason says what to change; a failure of the server itself says nothing was changed.
      setErr(status < 500 ? failText(e2) : `Could not rename ${group.name} (HTTP ${status}). Nothing was changed.`);
    }
  };
  return (
    <Modal
      titleId="renameGroupTitle"
      title={
        <>
          Rename the group <bdi>{group.name}</bdi>
        </>
      }
      onClose={props.onClose}
      initialFocus={field}
      className="sm sg-adm"
    >
      <form onSubmit={(e) => void save(e)} autoComplete="off">
        <div className="sbody">
          <div className="f">
            <label htmlFor="admin-rename-group">New name</label>
            <input
              className="field"
              id="admin-rename-group"
              maxLength={40}
              spellCheck={false}
              ref={field}
              value={name}
              aria-invalid={err ? true : undefined}
              aria-describedby={err ? "admin-rename-group-err admin-rename-group-format" : "admin-rename-group-format"}
              onChange={(e) => setName(e.target.value.toLowerCase())}
            />
          </div>
          {err && (
            <div className="err" role="alert" id="admin-rename-group-err">
              {err}
            </div>
          )}
          <p className="hint" id="admin-rename-group-format">
            {GROUP_NAME_FORMAT}
          </p>
          <p>Its channel is renamed with it, and keeps its history, people and agents. A line in the channel says who renamed it and from what to what. The old name is free at once. Everyone in the group is told, and the rename is recorded in the Admin log.</p>
        </div>
        <div className="sfoot">
          <span className="grow" />
          <button type="button" className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn pri" disabled={busy}>
            Rename group
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The question before an archived channel is unarchived (#1511). It has no name field: a name that is used by another group or channel refuses the unarchive and says so here, and the Admin renames that one first.
 * The refusal keeps the button inert (aria-disabled, so it keeps its focus and its reason) until the dialog is closed and opened again.
 */
export function UnarchiveChannelDialog(props: { api: AdminApi; row: ArchivedChannelRow; onClose: () => void; onDone: () => void; onLocked: () => void }) {
  const { api, row, onLocked } = props;
  const [err, setErr] = useState<{ taken: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy || err?.taken) return;
    setErr(null);
    setBusy(true);
    try {
      await api("POST", `/archived-channels/${row.id}/unarchive`);
      props.onDone();
    } catch (e) {
      setBusy(false);
      if (lockOn401(e, onLocked)) return;
      const status = e instanceof AdminError ? e.status : 500;
      if (status === 409) return setErr({ taken: true, text: "" });
      setErr({ taken: false, text: status < 500 ? failText(e) : `Could not unarchive ${row.group} (HTTP ${status}). Nothing was changed.` });
    }
  };
  return (
    <Modal
      titleId="unarchiveChannelTitle"
      title={
        <>
          Unarchive <bdi>{row.name}</bdi>?
        </>
      }
      onClose={props.onClose}
      className="sm sg-adm gc-wide"
    >
      <div className="sbody">
        <p>
          The channel comes back to Chat as <code>{row.group}</code>, with its {row.messages} {row.messages === 1 ? "message" : "messages"} and its membership lines. Nothing in it is shown on this page, and an Admin who reads it afterwards sees the warning first and tells its members.
        </p>
        {err?.taken && (
          <div className="err" role="alert" id="unarchive-channel-err">
            <b>Cannot unarchive.</b> The name <code>{row.group}</code> is used by another group or channel. Rename that group in Admin &gt; Groups, or the channel that has the name in Chat, then try again.
          </div>
        )}
        {err && !err.taken && (
          <div className="err" role="alert" id="unarchive-channel-err">
            {err.text}
          </div>
        )}
        <p className="hint">If the name is used by another group or channel, unarchive is refused and says so here. Nothing is renamed for you.</p>
        <div className="gc-see">
          <h3>Who is told</h3>
          <p>
            All Admins and the {peopleWord(row.people)} who were in it when it was archived, who get access again. Each sees a lower-right notice in the console and a callout in podium-reporter, never sent to the model. The Admin log records who unarchived it, which channel and when, never any text.
          </p>
        </div>
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button type="button" className="btn pri" aria-disabled={err?.taken ? true : undefined} aria-describedby={err ? "unarchive-channel-err" : undefined} disabled={busy} onClick={() => void go()}>
          Unarchive channel
        </button>
      </div>
    </Modal>
  );
}

/** The three questions before a permanent delete of an archived channel (#1496, mockup/podium-delete-archived-channel.html): the first request, the only Admin's, and the approval that completes the set. */
export type DeleteMode = "ask" | "single" | "last";

const DELETE_TEXT: Record<DeleteMode, string> = { ask: "Request permanent delete", single: "Delete permanently", last: "Approve and delete" };

/** "Dana asked, and Priya and Alex approved." for the last approval's question: who asked and who has said yes so far. */
function askedAndApproved(row: ArchivedChannelRow): string {
  const r = row.request;
  if (!r) return "";
  const others = r.approved.filter((a) => a.id !== r.requestedById).map((a) => a.name);
  return `${r.requestedByName} asked${others.length ? `, and ${others.join(" and ")} approved` : ""}.`;
}

export function DeleteChannelDialog(props: { api: AdminApi; row: ArchivedChannelRow; mode: DeleteMode; admins: number; onClose: () => void; onDone: (state: string, approved: number, of: number) => void; onStale: () => void; onLocked: () => void }) {
  const { api, row, mode, admins, onLocked } = props;
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const step: DeleteStep = mode === "last" ? "approve" : "request";
  const total = mode === "last" && row.request ? row.request.approved.length + row.request.pending.length : admins;
  const go = async () => {
    if (busy) return;
    setErr("");
    setBusy(true);
    try {
      const out = await deleteStep(api, row.id, step);
      props.onDone("state" in out ? out.state : "open", "approved" in out ? out.approved : 0, "of" in out ? out.of : 0);
    } catch (e) {
      setBusy(false);
      if (lockOn401(e, onLocked)) return;
      const status = e instanceof AdminError ? e.status : 500;
      // The row changed under this Admin (an answer, a lapse, an unarchive): read the list again so the menu says what is true now.
      if (status === 404 || status === 409) props.onStale();
      setErr(status < 500 ? failText(e) : `Could not ${mode === "last" ? "approve" : "delete"} ${row.name} (HTTP ${status}). Nothing was changed.`);
    }
  };
  return (
    <Modal
      titleId="deleteChannelTitle"
      title={
        mode === "last" ? (
          <>
            Approve deleting <bdi>{row.name}</bdi>?
          </>
        ) : (
          <>
            Delete <bdi>{row.name}</bdi> permanently?
          </>
        )
      }
      onClose={props.onClose}
      className="sm sg-adm gc-wide"
    >
      <div className="sbody">
        {mode === "ask" && (
          <p>
            This asks every Admin to approve. Nothing is deleted until all {total} have approved. Your request counts as your approval.
          </p>
        )}
        {mode === "single" && (
          <p>
            You are the only Admin, so your approval is enough. <b>It is deleted when you confirm.</b> The Admin log records that no other Admin existed.
          </p>
        )}
        {mode === "last" && (
          <p>
            <b>Your approval is the last one.</b> {askedAndApproved(row)} When you approve, the channel is deleted at once.
          </p>
        )}
        {err && (
          <div className="err" role="alert" id="delete-channel-err">
            {err}
          </div>
        )}
        <div className="gc-see">
          <h3>What is removed</h3>
          <p>
            Its {plural(row.messages, "message", "messages")}, its membership lines, its acknowledgements and its memberships.
          </p>
          <h3>What stays</h3>
          <p>The group id and the spend history under it.</p>
          <p>
            <b>It cannot be undone, and it cannot be unarchived.</b>
          </p>
        </div>
        {mode === "ask" && (
          <div className="gc-see">
            <h3>How it ends</h3>
            <p>One refusal ends the request. With no answer it lapses after 7 days and deletes nothing, and it can be asked again. While it is open, this channel cannot be unarchived.</p>
          </div>
        )}
        <div className="gc-see">
          <h3>Who is told</h3>
          <p>
            {mode === "single"
              ? "The Admin log records it."
              : `All ${total} Admins, now and again at each answer, a lapse and the delete. Each sees a notice in the lower-right corner of the console and a callout in podium-reporter, never sent to the model. The Admin log records who and when, never any text.`}
          </p>
        </div>
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button type="button" className="btn bad" aria-describedby={err ? "delete-channel-err" : undefined} disabled={busy} onClick={() => void go()}>
          {DELETE_TEXT[mode]}
        </button>
      </div>
    </Modal>
  );
}
