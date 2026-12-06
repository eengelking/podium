// The dialogs of Admin > Groups (#1390): a group's people, who can be added and removed, and the question before a group is deleted.
import { useRef, useState, type FormEvent } from "react";
import { Modal } from "../components/Modal";
import { AdminError, type AdminApi, type GroupSummary, type MemberList, type PersonPick } from "./adminApi";
import { deleteWords, groupsWord, peopleWord } from "./groupWords";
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
