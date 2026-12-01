import { useEffect, useRef, useState, type FormEvent } from "react";
import { Tip } from "../components/Tip";
import { AdminError, query, type AdminApi, type GroupRow, type Paged, type Sorting } from "./adminApi";
import { DeleteGroupDialog, GroupPeopleDialog } from "./GroupDialogs";
import { ADMINISTRATORS, peopleWord } from "./groupWords";
import { Pager } from "./Pager";
import { Panel, Section } from "./Page";
import { SortTh } from "./SortTh";
import { failText, useList } from "./useList";

export interface GroupPaging {
  page: number;
  pageSize: number;
  sort: string;
  dir: Sorting["dir"];
}

export function GroupsTab(
  props: GroupPaging & {
    api: AdminApi;
    onPaging: (p: Partial<GroupPaging>) => void;
    onCount: (n: number) => void;
    onLocked: () => void;
    onRemovedSelf: () => void;
  },
) {
  const { api, page, pageSize, sort, dir, onCount } = props;
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<{ kind: "people" | "delete"; group: GroupRow } | null>(null);
  const opener = useRef<Element | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const list = useList<Paged<GroupRow>>(api, `/groups${query({ page, pageSize, sort, dir })}`, props.onLocked);
  const total = list.data?.total;
  useEffect(() => {
    if (total !== undefined) onCount(total);
  }, [total, onCount]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return setErr("Enter a group name.");
    setErr("");
    try {
      await api("POST", "/groups", { name: n });
      setName("");
      list.reload();
    } catch (e2) {
      if (e2 instanceof AdminError && e2.status === 401) props.onLocked();
      else setErr(failText(e2));
    }
  };
  const show = (kind: "people" | "delete", group: GroupRow) => {
    opener.current = document.activeElement;
    setOpen({ kind, group });
  };
  const close = () => {
    setOpen(null);
    const el = opener.current;
    opener.current = null;
    if (el instanceof HTMLElement && el.isConnected) el.focus();
    else nameField.current?.focus();
  };

  const rows = list.data?.rows ?? [];
  const by: Sorting = { sort, dir };
  const onSort = (next: Sorting) => props.onPaging({ ...next, page: 1 });
  return (
    <>
      <Section id="admin-create-group-h" title="Create group" help="A person can be in any number of groups. Groups arrange the console, and the built-in Administrators group also lets its people open Admin with their own token.">
        <Panel>
          <form className="tool alone" onSubmit={(e) => void create(e)} autoComplete="off">
            <div className="f grow">
              <label htmlFor="admin-new-group">Name</label>
              <input ref={nameField} className="field" id="admin-new-group" placeholder="For example Frontend, Backend or DevOps" maxLength={24} value={name} aria-invalid={err ? true : undefined} onChange={(e) => setName(e.target.value)} />
            </div>
            <button type="submit" className="btn pri">
              Create group
            </button>
          </form>
          {err && (
            <div className="err" role="alert">
              {err}
            </div>
          )}
        </Panel>
      </Section>
      <Section id="admin-groups-h" title="Manage groups" help="Deleting a group takes its people out of it. They stay in their other groups.">
        <Panel>
          {list.error && (
            <div className="err" role="alert">
              Could not load groups ({list.error}).
            </div>
          )}
          {list.data && rows.length === 0 ? (
            <div className="empty">No groups yet. Create one above, then pick it for a person on the People page.</div>
          ) : (
            list.data && (
              <>
                <div className="tw2 scroll" tabIndex={0} aria-label="Groups">
                  <table className="ptab sg-fixed sg-gpage" aria-label="Groups">
                    <colgroup>
                      <col className="sg-c-gname" />
                      <col />
                      <col className="sg-c-acts" />
                    </colgroup>
                    <thead>
                      <tr>
                        <SortTh label="Group" k="name" by={by} onSort={onSort} />
                        <SortTh label="People" k="count" by={by} onSort={onSort} />
                        <th scope="col">
                          <span className="vh">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((g) => {
                        const count = g.memberCount ? peopleWord(g.memberCount) : "No one";
                        return (
                          <tr key={g.id}>
                            <td>
                              <span className="who" title={g.name}>
                                {g.name}
                              </span>
                              {g.builtIn && (
                                <Tip text="A person in this group can open Admin with their own token. The admin secret also opens it.">
                                  <span className="atag">built in</span>
                                </Tip>
                              )}
                            </td>
                            <td>
                              <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`${count} in ${g.name}`} onClick={() => show("people", g)}>
                                {count}
                              </button>
                            </td>
                            <td>
                              <div className="acts">
                                {g.builtIn ? (
                                  // Not `disabled`: it keeps hover and focus, so it can say why.
                                  <Tip bare text={`${ADMINISTRATORS} is built in. It cannot be renamed or deleted.`}>
                                    {(tip) => (
                                      <button type="button" className="btn sm" aria-disabled="true" aria-describedby={tip} aria-label={`Delete the group ${g.name}`}>
                                        Delete
                                      </button>
                                    )}
                                  </Tip>
                                ) : (
                                  <button type="button" className="btn sm dng" aria-haspopup="dialog" aria-label={`Delete the group ${g.name}`} onClick={() => show("delete", g)}>
                                    Delete
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="pm-note">
                  <p className="hint">A person in several groups is counted in each. The wall and the reports count them once, in the group they have been in longest.</p>
                </div>
              </>
            )
          )}
          {list.data && list.data.total > 0 && (
            <Pager id="admin-groups" page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => props.onPaging({ page: n })} onSize={(n) => props.onPaging({ pageSize: n, page: 1 })} />
          )}
        </Panel>
      </Section>
      {open?.kind === "people" && <GroupPeopleDialog api={api} group={open.group} onClose={close} onLocked={props.onLocked} onRemovedSelf={props.onRemovedSelf} onChanged={list.reload} />}
      {open?.kind === "delete" && (
        <DeleteGroupDialog
          api={api}
          group={open.group}
          onClose={close}
          onLocked={props.onLocked}
          onDeleted={() => {
            setOpen(null);
            opener.current = null;
            list.reload();
            nameField.current?.focus();
          }}
        />
      )}
    </>
  );
}
