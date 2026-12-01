// The lists a person's count buttons open on Admin > People (#1390): their groups, which can be added and removed, and the
// machines that have reported with their token, which are only read.
import { useEffect, useRef } from "react";
import type { AdminApi, GroupPick, MachineList, PersonGroupList } from "./adminApi";
import { groupPickLine, groupsWord, plural } from "./groupWords";
import { Finder, ListDialog, useDialogList, useLastPage } from "./ListDialog";
import { ChangeLines, RemoveButton, useMembership } from "./membership";
import { SearchPick } from "./SearchPick";
import { SortTh } from "./SortTh";
import { lockOn401, useList } from "./useList";
import { when } from "./when";

interface DialogProps {
  api: AdminApi;
  person: { id: number; name: string };
  onClose: () => void;
  onLocked: () => void;
}

const loadError = (what: string, error: string) => (
  <div className="err" role="alert">
    Could not load {what} ({error}). Close this and open it again.
  </div>
);

export function PersonGroupsDialog(props: DialogProps & { onRemovedSelf: () => void; onChanged: () => void }) {
  const { api, onLocked } = props;
  const list = useDialogList("name");
  const groups = useList<PersonGroupList>(api, `/people/${props.person.id}/groups${list.params()}`, onLocked);
  useLastPage(list, groups.data);
  const input = useRef<HTMLInputElement>(null);
  const closeList = useRef<(() => boolean) | null>(null);
  const done = useRef<HTMLButtonElement>(null);
  const m = useMembership({
    api,
    onLocked,
    onRemovedSelf: props.onRemovedSelf,
    onChanged: () => {
      groups.reload();
      props.onChanged();
    },
    back: input,
    instead: done,
    named: (c) => c.group.name,
  });
  const data = groups.data;
  const person = data?.person;
  const name = person?.name ?? props.person.name;
  const title = (
    <>
      Groups of <bdi>{name}</bdi>
    </>
  );
  const dead = person ? person.revokedAt !== null : false;
  const none = person?.groupCount === 0;
  let why = "";
  if (dead) why = "Their token is revoked. Issue a new token to change their groups.";
  else if (person && data && person.groupCount >= data.groupsTotal) why = "They are in every group. Create another on the Groups page.";
  // A field that is disabled under the focus drops it to the body, so Done takes it.
  useEffect(() => {
    const at = document.activeElement;
    if (why && (at === input.current || at === document.body)) done.current?.focus();
  }, [why]);
  if (!data && groups.error) {
    return (
      <ListDialog title={title} onClose={props.onClose} bare>
        {loadError("their groups", groups.error)}
      </ListDialog>
    );
  }
  let sub: string | undefined;
  if (person) sub = none ? "In no group" : `In ${groupsWord(person.groupCount)}`;
  const rows = data?.rows ?? [];
  return (
    <ListDialog
      title={title}
      sub={sub}
      doneRef={done}
      onClose={props.onClose}
      onEscape={() => {
        if (closeList.current?.()) return true;
        if (!m.ask) return false;
        m.cancel();
        return true;
      }}
      bare={none}
      note={m.note || (dead || !data ? "" : "Each change is saved as you make it.")}
      pager={data && rows.length > 0 ? { total: data.total, page: data.page, pageSize: data.pageSize, onPage: list.setPage, onSize: list.onSize } : null}
      top={
        data && (
          <>
            <div className="tool">
              <SearchPick<GroupPick>
                api={api}
                id="dlg-add"
                label="Add a group"
                one="group"
                many="groups"
                path="/groups/pick"
                params={{ person: props.person.id }}
                why={why}
                inputRef={input}
                escapeRef={closeList}
                onError={(e) => lockOn401(e, onLocked)}
                option={(g) => ({
                  key: g.id,
                  name: g.name,
                  sub: groupPickLine(g),
                  off: g.has ? "Already in it" : "",
                })}
                onPick={(g) => m.choose({ add: true, person: data.person, group: g })}
              />
            </div>
            <ChangeLines m={m} />
            {!none && <Finder label="Search existing groups" placeholder="Part of a group name" list={list} />}
          </>
        )
      }
    >
      {groups.error && loadError("their groups", groups.error)}
      {!data && !groups.error && <div className="empty">Loading…</div>}
      {data &&
        (none ? (
          <div className="empty">No group yet. Search above to add one.</div>
        ) : rows.length === 0 ? (
          <div className="empty">None of their groups matches “{list.q}”. Clear the search to see them all.</div>
        ) : (
          <table className="ptab sg-fixed sg-dlgt" aria-label={`Groups of ${name}`}>
            <colgroup>
              <col />
              <col className="sg-c-num" />
              <col className="sg-c-rm" />
            </colgroup>
            <thead>
              <tr>
                <SortTh label="Group" k="name" by={list.by} onSort={list.onSort} />
                <SortTh label="People" k="count" by={list.by} onSort={list.onSort} />
                <th scope="col">
                  <span className="vh">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.id}>
                  <td>
                    <span className="who sg-name" title={g.name}>
                      {g.name}
                      {g.builtIn && <span className="atag">built in</span>}
                    </span>
                  </td>
                  <td>{g.memberCount}</td>
                  <td>{!dead && <RemoveButton label={`Remove ${name} from ${g.name}`} admins={g.builtIn} onClick={() => m.choose({ add: false, person: data.person, group: g })} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
    </ListDialog>
  );
}

export function MachinesDialog(props: DialogProps) {
  const list = useDialogList("name");
  const machines = useList<MachineList>(props.api, `/people/${props.person.id}/machines${list.params()}`, props.onLocked);
  useLastPage(list, machines.data);
  const data = machines.data;
  const title = (
    <>
      Machines seen for <bdi>{props.person.name}</bdi>
    </>
  );
  if (!data && machines.error) {
    return (
      <ListDialog title={title} onClose={props.onClose} bare>
        {loadError("their machines", machines.error)}
      </ListDialog>
    );
  }
  const rows = data?.rows ?? [];
  return (
    <ListDialog
      title={title}
      // The server keeps at most 10, and drops one unseen for 30 days only when the person next reports, so neither is claimed of what is listed.
      sub={data ? `${plural(data.machineCount, "machine", "machines")}, at most 10 kept` : undefined}
      note="A machine unseen for 30 days is dropped at their next report."
      onClose={props.onClose}
      pager={data && rows.length > 0 ? { total: data.total, page: data.page, pageSize: data.pageSize, onPage: list.setPage, onSize: list.onSize } : null}
      top={<Finder label="Search their machines" placeholder="Part of a machine name" list={list} />}
    >
      {machines.error && loadError("their machines", machines.error)}
      {!data && !machines.error && <div className="empty">Loading…</div>}
      {data &&
        (rows.length === 0 ? (
          <div className="empty">{list.q ? `No machine matches “${list.q}”. Clear the search to see them all.` : "No machine has reported yet."}</div>
        ) : (
          <table className="ptab sg-fixed sg-dlgt" aria-label={`Machines seen for ${props.person.name}`}>
            <colgroup>
              <col />
              <col className="sg-c-seen" />
            </colgroup>
            <thead>
              <tr>
                <SortTh label="Machine" k="name" by={list.by} onSort={list.onSort} />
                <SortTh label="Last seen" k="seen" by={list.by} onSort={list.onSort} />
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.name}>
                  <td>
                    <span className="sg-name mono" title={x.name}>
                      <bdi>{x.name}</bdi>
                    </span>
                  </td>
                  <td className="mono muted">{when(x.lastSeenAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
    </ListDialog>
  );
}
