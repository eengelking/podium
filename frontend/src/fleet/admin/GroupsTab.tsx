import { useEffect, useRef, useState, type FormEvent } from "react";
import { Tip } from "../components/Tip";
import { AdminError, query, type AdminApi, type GroupRename, type GroupRow, type Paged, type Sorting } from "./adminApi";
import { DeleteGroupDialog, GroupPeopleDialog, RenameGroupDialog } from "./GroupDialogs";
import { channelWords, peopleWord, plural } from "./groupWords";
import { Pager } from "./Pager";
import { Panel, Section } from "./Page";
import { SortTh } from "./SortTh";
import { failText, useList } from "./useList";

/** How many of the groups the upgrade renamed Admin > Groups names; the Admin log has all of them. */
const SHOWN_RENAMES = 10;

export interface GroupPaging {
  page: number;
  pageSize: number;
  sort: string;
  dir: Sorting["dir"];
}

/** The second line under a group's name: its channel, with a lock when there is one (the same shape as the mockup). */
function ChannelLine({ group }: { group: GroupRow }) {
  return (
    <span className="hint gc-ch2" title={channelWords(group)}>
      {group.hasChannel && (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
          <path d="M5.5 7V5a2.5 2.5 0 015 0v2" />
        </svg>
      )}
      {channelWords(group)}
    </span>
  );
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
  const [open, setOpen] = useState<{ kind: "people" | "delete" | "rename"; group: GroupRow } | null>(null);
  const opener = useRef<Element | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const list = useList<Paged<GroupRow>>(api, `/groups${query({ page, pageSize, sort, dir })}`, props.onLocked);
  const renamed = useList<{ renames: GroupRename[] }>(api, "/groups/renamed", props.onLocked);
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
  const show = (kind: "people" | "delete" | "rename", group: GroupRow) => {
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

  const renames = renamed.data?.renames ?? [];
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
              <input ref={nameField} className="field" id="admin-new-group" placeholder="For example frontend, backend or devops" maxLength={40} value={name} aria-invalid={err ? true : undefined} aria-describedby="admin-new-group-format" onChange={(e) => setName(e.target.value)} />
              <span className="hint" id="admin-new-group-format">
                1 to 40 lowercase letters, digits or hyphens, starting with a letter or digit. A capital is made lowercase. A group and a public channel cannot have the same name, and general and group are reserved.
              </span>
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
      <Section id="admin-groups-h" title="Manage groups" help="Rename a group and its channel is renamed with it. Deleting a group archives it. Its people stay in it, and it gives them no access to its projects while it is archived.">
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
                              <div className="gc-g">
                                <span>
                                  <span className="who" title={g.name}>
                                    {g.name}
                                  </span>
                                  {g.builtIn && (
                                    <Tip text="A person in this group can open Admin with their own token. The admin secret also opens it.">
                                      <span className="atag">built in</span>
                                    </Tip>
                                  )}
                                </span>
                                <ChannelLine group={g} />
                              </div>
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
                                  <>
                                    <Tip bare text={`${g.name} is built in. It cannot be renamed.`}>
                                      {(tip) => (
                                        <button type="button" className="btn sm" aria-disabled="true" aria-describedby={tip} aria-label={`Rename the group ${g.name}, not allowed`}>
                                          Rename
                                        </button>
                                      )}
                                    </Tip>
                                    <Tip bare text={`${g.name} is built in. It cannot be renamed or deleted.`}>
                                      {(tip) => (
                                        <button type="button" className="btn sm" aria-disabled="true" aria-describedby={tip} aria-label={`Delete the group ${g.name}`}>
                                          Delete
                                        </button>
                                      )}
                                    </Tip>
                                  </>
                                ) : (
                                  <>
                                    <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Rename the group ${g.name}`} onClick={() => show("rename", g)}>
                                      Rename
                                    </button>
                                    <button type="button" className="btn sm dng" aria-haspopup="dialog" aria-label={`Delete the group ${g.name}`} onClick={() => show("delete", g)}>
                                      Delete
                                    </button>
                                  </>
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
                  <p className="hint">A person in several groups is in each one's People count and listed under each on the wall. Their spend is counted once, in the group they have been in longest.</p>
                  <p className="hint">A group you delete is archived and listed in Archived channels, where an Admin can unarchive it. That holds for a group with no channel too. Each archive is one entry in the Admin log.</p>
                </div>
                {renames.length > 0 && (
                  <div className="pm-note" id="admin-group-renames" role="status">
                    <p className="hint">{`${plural(renames.length, "group was", "groups were")} renamed when Podium was upgraded, so every name follows the channel format. Each rename is in the Admin log.`}</p>
                    {renames.slice(0, SHOWN_RENAMES).map((r) => (
                      <p className="hint" key={r.seq}>
                        {r.from} is now {r.to}.
                      </p>
                    ))}
                    {renames.length > SHOWN_RENAMES && <p className="hint">{`And ${renames.length - SHOWN_RENAMES} more.`}</p>}
                  </div>
                )}
              </>
            )
          )}
          {list.data && list.data.total > 0 && (
            <Pager id="admin-groups" page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => props.onPaging({ page: n })} onSize={(n) => props.onPaging({ pageSize: n, page: 1 })} />
          )}
        </Panel>
      </Section>
      {open?.kind === "people" && <GroupPeopleDialog api={api} group={open.group} onClose={close} onLocked={props.onLocked} onRemovedSelf={props.onRemovedSelf} onChanged={list.reload} />}
      {open?.kind === "rename" && (
        <RenameGroupDialog
          api={api}
          group={open.group}
          onClose={close}
          onLocked={props.onLocked}
          onRenamed={() => {
            close();
            list.reload();
          }}
        />
      )}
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
